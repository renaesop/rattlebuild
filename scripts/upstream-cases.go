// Read test literals with Go's standard library. No esbuild code is linked.
package main

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"
)

type check struct {
	ID       string
	Helper   string
	Input    string
	Expected string
}

type inventory struct {
	Files         int
	Tests         []string
	Checks        []check
	UnmappedCalls []string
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
	case *ast.ParenExpr:
		return literal(x.X)
	}
	return "", false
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
				if (group == "js_parser" || group == "js_printer" || group == "css_printer") && len(call.Args) == 3 {
					switch ident.Name {
					case "expectPrinted", "expectPrintedMinify", "expectPrintedTS", "expectPrintedTSX":
						input, ok := literal(call.Args[1])
						expected, ok2 := literal(call.Args[2])
						if ok && ok2 {
							result.Checks = append(result.Checks, check{id, ident.Name, input, expected})
							return true
						}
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
