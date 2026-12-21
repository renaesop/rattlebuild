// Read test literals with Go's standard library. No esbuild code is linked.
package main

import (
	"encoding/json"
	"go/ast"
	"go/constant"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"
)

type jsxOptions struct {
	Development            bool
	ImportSource           string
	OmitJSXRuntimeForTests bool
	SideEffects            bool
}

type check struct {
	ID        string
	Helper    string
	Input     string
	Expected  string
	Target    int `json:",omitempty"`
	Log       string
	Surrogate *uint16     `json:",omitempty"`
	JSX       *jsxOptions `json:",omitempty"`
}

type inventory struct {
	Files         int
	Tests         []string
	Checks        []check
	UnmappedCalls []string
}

func qualified(call *ast.CallExpr, pkg, name string) bool {
	sel, ok := call.Fun.(*ast.SelectorExpr)
	if !ok || sel.Sel.Name != name {
		return false
	}
	id, ok := sel.X.(*ast.Ident)
	return ok && id.Name == pkg
}

// The expectNumber helper takes a float64. Round its original Go literal
// once and encode that value as round-trippable text for the JS adapter.
func numberLiteral(n ast.Expr) (string, bool) {
	if call, ok := n.(*ast.CallExpr); ok && len(call.Args) == 1 {
		if qualified(call, "math", "Inf") {
			arg, ok := call.Args[0].(*ast.BasicLit)
			return "Infinity", ok && arg.Kind == token.INT && arg.Value == "1"
		}
		if id, ok := call.Fun.(*ast.Ident); ok && id.Name == "float64" {
			n = call.Args[0]
		}
	}
	x, ok := n.(*ast.BasicLit)
	if !ok || (x.Kind != token.INT && x.Kind != token.FLOAT) {
		return "", false
	}
	v := constant.MakeFromLiteral(x.Value, x.Kind, 0)
	if v.Kind() == constant.Unknown {
		return "", false
	}
	f, _ := constant.Float64Val(v)
	return strconv.FormatFloat(f, 'g', -1, 64), true
}

// Go fixtures encode lone UTF-16 surrogates as three WTF-8 bytes.
// JSON strings would silently replace them with U+FFFD. Export only
// this exceptional literal as a number and compare the code unit.
func surrogate(n ast.Expr) *uint16 {
	lit, ok := n.(*ast.BasicLit)
	if !ok || lit.Kind != token.STRING {
		return nil
	}
	s, err := strconv.Unquote(lit.Value)
	if err != nil || len(s) != 3 || s[0] != 0xed || s[1] < 0xa0 || s[1] > 0xbf || s[2]&0xc0 != 0x80 {
		return nil
	}
	unit := uint16(0xd000) | uint16(s[1]&63)<<6 | uint16(s[2]&63)
	return &unit
}

func literal(n ast.Expr) (string, bool) {
	switch x := n.(type) {
	case *ast.BasicLit:
		if x.Kind == token.STRING {
			s, err := strconv.Unquote(x.Value)
			return s, err == nil && utf8.ValidString(s)
		}
	case *ast.BinaryExpr:
		if x.Op == token.ADD {
			a, ok := literal(x.X)
			b, ok2 := literal(x.Y)
			return a + b, ok && ok2
		}
	case *ast.CallExpr:
		if qualified(x, "strings", "Repeat") && len(x.Args) == 2 {
			text, ok := literal(x.Args[0])
			count, ok2 := x.Args[1].(*ast.BasicLit)
			if ok && ok2 && count.Kind == token.INT {
				n, err := strconv.ParseUint(count.Value, 0, 32)
				if err == nil && n <= 262144 && uint64(len(text))*n <= 262144 {
					return strings.Repeat(text, int(n)), true
				}
			}
		}
	case *ast.ParenExpr:
		return literal(x.X)
	}
	return "", false
}

func jsxLiteral(expr ast.Expr) *jsxOptions {
	value, ok := expr.(*ast.CompositeLit)
	if !ok {
		return nil
	}
	typ, ok := value.Type.(*ast.Ident)
	if !ok || typ.Name != "JSXAutomaticTestOptions" {
		return nil
	}
	var options jsxOptions
	seen := make(map[string]bool)
	for _, item := range value.Elts {
		pair, ok := item.(*ast.KeyValueExpr)
		if !ok {
			return nil
		}
		key, ok := pair.Key.(*ast.Ident)
		if !ok || seen[key.Name] {
			return nil
		}
		seen[key.Name] = true
		if key.Name == "ImportSource" {
			options.ImportSource, ok = literal(pair.Value)
			if !ok {
				return nil
			}
			continue
		}
		b, ok := pair.Value.(*ast.Ident)
		if !ok || b.Obj != nil || (b.Name != "true" && b.Name != "false") {
			return nil
		}
		switch key.Name {
		case "Development":
			options.Development = b.Name == "true"
		case "OmitJSXRuntimeForTests":
			options.OmitJSXRuntimeForTests = b.Name == "true"
		case "SideEffects":
			options.SideEffects = b.Name == "true"
		default:
			return nil
		}
	}
	return &options
}

func automaticJSX(call *ast.CallExpr) bool {
	id, ok := call.Fun.(*ast.Ident)
	return ok && (id.Obj == nil || id.Obj.Kind == ast.Fun) && len(call.Args) == 4 &&
		(id.Name == "expectPrintedJSXAutomatic" || id.Name == "expectParseErrorJSXAutomatic")
}

func cssLogCall(call *ast.CallExpr) bool {
	id, ok := call.Fun.(*ast.Ident)
	if !ok || (id.Obj != nil && id.Obj.Kind != ast.Fun) || len(call.Args) != 4 {
		return false
	}
	switch id.Name {
	case "expectPrinted", "expectPrintedMinify", "expectPrintedMangle", "expectPrintedMangleMinify":
		return true
	}
	return false
}

// Only count direct, unconditional statements. For a named configuration,
// resolve its actual local declaration and require every other use of the
// binding to pass its value to one of the same helpers. This rules out
// reassignment, field mutation, address-taking, and aliases even in branches.
func fixedArgument(body *ast.BlockStmt, call *ast.CallExpr, slot int, accepts func(*ast.CallExpr) bool) ast.Expr {
	var declaration *ast.AssignStmt
	arg, named := call.Args[slot].(*ast.Ident)
	if named {
		if arg.Obj == nil {
			return nil
		}
		declaration, _ = arg.Obj.Decl.(*ast.AssignStmt)
		if declaration == nil || declaration.Tok != token.DEFINE || len(declaration.Lhs) != 1 || len(declaration.Rhs) != 1 {
			return nil
		}
	}
	declared := !named
	direct := false
	for _, stmt := range body.List {
		if stmt == declaration {
			declared = true
		}
		if expr, ok := stmt.(*ast.ExprStmt); ok && expr.X == call {
			direct = true
			break
		}
	}
	if !direct || !declared {
		return nil
	}
	initial := call.Args[slot]
	allowed := make(map[ast.Node]bool)
	if named {
		initial = declaration.Rhs[0]
		allowed[declaration.Lhs[0]] = true
	}
	safe := true
	ast.Inspect(body, func(n ast.Node) bool {
		switch x := n.(type) {
		case *ast.ReturnStmt:
			// Even a direct call can be skipped by a guard above it.
			safe = safe && x.Pos() > call.Pos()
		case *ast.BranchStmt:
			safe = safe && x.Tok != token.GOTO
		case *ast.CallExpr:
			if accepts(x) {
				allowed[x.Args[slot]] = true
			}
		case *ast.Ident:
			if named && x.Obj == arg.Obj && !allowed[x] {
				safe = false
			}
		}
		return safe
	})
	if !safe {
		return nil
	}
	return initial
}

func main() {
	root := os.Args[1]
	var result inventory
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() || !strings.HasSuffix(path, "_test.go") {
			return nil
		}
		name, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		name = filepath.ToSlash(name)
		files := token.NewFileSet()
		f, err := parser.ParseFile(files, path, nil, 0)
		if err != nil {
			return err
		}
		result.Files++
		for _, decl := range f.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if !ok || fn.Recv != nil || !strings.HasPrefix(fn.Name.Name, "Test") {
				continue
			}
			test := name + "/" + fn.Name.Name
			result.Tests = append(result.Tests, test)
			ast.Inspect(fn.Body, func(n ast.Node) bool {
				call, ok := n.(*ast.CallExpr)
				if !ok {
					return true
				}
				ident, ok := call.Fun.(*ast.Ident)
				if !ok || !strings.HasPrefix(ident.Name, "expect") {
					return true
				}
				pos := files.Position(call.Pos())
				id := test + ":" + strconv.Itoa(pos.Line) + ":" + strconv.Itoa(pos.Column)
				group := filepath.Base(filepath.Dir(name))
				// A parser assertion includes the exact diagnostic log in
				// addition to the emitted CSS. Keep even non-empty logs.
				take := false
				switch group {
				case "js_lexer":
					switch ident.Name {
					case "expectString", "expectLexerErrorString", "expectLexerError", "expectNumber", "expectBigInteger", "expectHashbang", "expectIdentifier":
						take = len(call.Args) == 3
					}
				case "js_parser", "js_printer":
					switch ident.Name {
					case "expectPrintedTarget", "expectPrintedTargetASCII", "expectPrintedTargetMinify", "expectPrintedTargetMangle",
						"expectPrintedMangleTarget", "expectPrintedTargetTS", "expectPrintedAssignSemanticsTargetTS", "expectParseErrorTarget", "expectParseErrorTargetASCII", "expectParseErrorTargetTS":
						// The target is a separate integer argument. Preserve every
						// expected byte, including helper references and diagnostics.
						if len(call.Args) == 4 {
							if v, ok := call.Args[1].(*ast.BasicLit); ok && v.Kind == token.INT {
								version, err := strconv.Atoi(v.Value)
								input, a := literal(call.Args[2])
								expected, b := literal(call.Args[3])
								if err == nil && version > 0 && a && b {
									result.Checks = append(result.Checks, check{ID: id, Helper: ident.Name, Input: input, Expected: expected, Target: version})
									return true
								}
							}
						}
					case "expectParseError", "expectParseErrorTS", "expectParseErrorJSX", "expectParseErrorTSX":
						take = group == "js_parser" && len(call.Args) == 3
					case "expectPrintedJSXAutomatic", "expectParseErrorJSXAutomatic":
						if group == "js_parser" && automaticJSX(call) {
							input, a := literal(call.Args[2])
							expected, b := literal(call.Args[3])
							if a && b {
								if options := jsxLiteral(fixedArgument(fn.Body, call, 1, automaticJSX)); options != nil {
									result.Checks = append(result.Checks, check{ID: id, Helper: ident.Name, Input: input, Expected: expected, JSX: options})
									return true
								}
							}
						}
					case "expectPrintedNormalAndMangle":
						if group == "js_parser" && len(call.Args) == 4 {
							input, a := literal(call.Args[1])
							normal, b := literal(call.Args[2])
							mangle, c := literal(call.Args[3])
							if a && b && c {
								result.Checks = append(result.Checks,
									check{ID: id + ":normal", Helper: "expectPrinted", Input: input, Expected: normal},
									check{ID: id + ":mangle", Helper: "expectPrintedMangle", Input: input, Expected: mangle})
								return true
							}
						}
					case "expectPrintedMangle", "expectPrintedMangleMinify", "expectPrintedMangleJSX", "expectPrintedMangleTS":
						take = len(call.Args) == 3
					case "expectPrintedJSX":
						// The parser helper asserts two distinct outputs for the
						// same input. The printer helper only asserts preservation.
						if group == "js_parser" && len(call.Args) == 4 {
							input, a := literal(call.Args[1])
							preserve, b := literal(call.Args[2])
							transform, c := literal(call.Args[3])
							if a && b && c {
								result.Checks = append(result.Checks,
									check{ID: id + ":preserve", Helper: ident.Name, Input: input, Expected: preserve},
									check{ID: id + ":transform", Helper: ident.Name, Input: input, Expected: transform})
								return true
							}
						}
						take = group == "js_printer" && len(call.Args) == 3
					case "expectPrintedJSXMinify", "expectPrintedJSXASCII", "expectPrintedJSXSideEffects":
						take = len(call.Args) == 3
					case "expectPrinted", "expectPrintedMinify", "expectPrintedTS", "expectPrintedAssignSemanticsTS", "expectPrintedTSX", "expectPrintedASCII", "expectPrintedMinifyASCII":
						take = len(call.Args) == 3
					}
				case "css_printer":
					switch ident.Name {
					case "expectPrinted", "expectPrintedMinify", "expectPrintedASCII", "expectPrintedString":
						take = len(call.Args) == 3
					}
				case "css_parser":
					take = (ident.Name == "expectPrinted" || ident.Name == "expectPrintedMinify" || ident.Name == "expectPrintedMangle" || ident.Name == "expectPrintedMangleMinify") && len(call.Args) == 4
				}
				if take {
					input, ok := literal(call.Args[1])
					expected, ok2 := literal(call.Args[2])
					var unit *uint16
					if ident.Name == "expectString" && !ok2 {
						unit = surrogate(call.Args[2])
						ok2 = unit != nil
						expected = ""
					}
					if ident.Name == "expectNumber" {
						expected, ok2 = numberLiteral(call.Args[2])
					}
					log, ok3 := "", true
					if len(call.Args) == 4 {
						log, ok3 = literal(call.Args[3])
						if !ok3 && group == "css_parser" && cssLogCall(call) {
							log, ok3 = literal(fixedArgument(fn.Body, call, 3, cssLogCall))
						}
					}
					if ok && ok2 && ok3 {
						result.Checks = append(result.Checks, check{ID: id, Helper: ident.Name, Input: input, Expected: expected, Log: log, Surrogate: unit})
						return true
					}
				}
				result.UnmappedCalls = append(result.UnmappedCalls, id)
				return true
			})
		}
		return nil
	})
	if err != nil {
		panic(err)
	}
	if err := json.NewEncoder(os.Stdout).Encode(&result); err != nil {
		panic(err)
	}
}
