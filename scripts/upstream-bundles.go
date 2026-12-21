// Run with: go run scripts/upstream-bundles.go <extracted upstream root>
//
// Read the original Unix fixtures and the committed snapshots without
// importing, building, or executing any upstream code. File names inside
// bundled.files are virtual data and are never passed to the host filesystem.
package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"
)

const directory = "internal/bundler_tests"
const splitter = "\n================================================================================\n"

type check struct {
	ID, Suite, Name, Helper             string
	Files                               map[string]any
	EntryPaths                          []string
	AbsWorkingDir                       string
	Options                             map[string]any
	Expected                            any
	ExpectedScanLog, ExpectedCompileLog string
}

type pending struct{ ID, Reason string }
type report struct {
	Snapshots int
	Checks    []check
	Pending   []pending
}

func fail(format string, args ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
	os.Exit(1)
}

func dirEntries(dir string) []os.DirEntry {
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() {
		fail("expected a regular directory for %s", filepath.Base(dir))
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		fail("cannot list %s", filepath.Base(dir))
	}
	return entries
}

// Resolve only fixed directory components and actual directory entries.
// Never interpolate a suite name or a test argument into an OS path.
func read(dir, file string) []byte {
	name := filepath.Join(dir, file)
	before, err := os.Lstat(name)
	if err != nil || !before.Mode().IsRegular() {
		fail("expected a regular file for %s", file)
	}
	f, err := os.Open(name)
	if err != nil {
		fail("cannot open %s", file)
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !os.SameFile(before, info) {
		fail("file changed while opening %s", file)
	}
	data, err := io.ReadAll(f)
	if err != nil {
		fail("cannot read %s", file)
	}
	return data
}

type snapshot struct{ suite, name string }

func snapshots(dir string) map[snapshot]string {
	result := make(map[snapshot]string)
	for _, entry := range dirEntries(dir) {
		file := entry.Name()
		if !strings.HasPrefix(file, "snapshots_") || !strings.HasSuffix(file, ".txt") {
			continue
		}
		suite := strings.TrimSuffix(strings.TrimPrefix(file, "snapshots_"), ".txt")
		// compareSnapshot normalizes CRLF and splits once at the first
		// newline. Preserve all other bytes, including a final newline.
		text := strings.ReplaceAll(string(read(dir, file)), "\r\n", "\n")
		for _, part := range strings.Split(text, splitter) {
			name, value, _ := strings.Cut(part, "\n")
			key := snapshot{suite, name}
			if name == "" || !utf8.ValidString(name) {
				fail("expected a nonempty UTF-8 snapshot name in %s", file)
			}
			if _, exists := result[key]; exists {
				fail("duplicate snapshot in %s", file)
			}
			result[key] = value
		}
	}
	return result
}

func ident(x ast.Expr) string {
	if id, ok := x.(*ast.Ident); ok {
		return id.Name
	}
	return ""
}

func qualified(x ast.Expr, pkg string) string {
	if sel, ok := x.(*ast.SelectorExpr); ok && ident(sel.X) == pkg {
		return sel.Sel.Name
	}
	return ""
}

// Go strings are byte strings. Only binary input files and binary
// snapshots get a tagged representation. Never replace invalid bytes with
// U+FFFD, and only validate UTF-8 after concatenating every literal part.
func bytesValue(s string) any {
	if utf8.ValidString(s) {
		return s
	}
	return struct{ Base64 string }{base64.StdEncoding.EncodeToString([]byte(s))}
}

func goString(x ast.Expr) (string, bool) {
	var b strings.Builder
	work := []ast.Expr{x}
	for len(work) > 0 {
		i := len(work) - 1
		part := work[i]
		work = work[:i]
		switch e := part.(type) {
		case *ast.ParenExpr:
			work = append(work, e.X)
		case *ast.BinaryExpr:
			if e.Op != token.ADD {
				return "", false
			}
			work = append(work, e.Y, e.X)
		case *ast.BasicLit:
			if e.Kind != token.STRING {
				return "", false
			}
			value, err := strconv.Unquote(e.Value)
			if err != nil {
				return "", false
			}
			b.WriteString(value)
		default:
			return "", false
		}
	}
	return b.String(), true
}

func literal(x ast.Expr) (string, bool) {
	s, ok := goString(x)
	return s, ok && utf8.ValidString(s)
}

func list(x ast.Expr) ([]string, bool) {
	c, ok := x.(*ast.CompositeLit)
	if !ok {
		return nil, false
	}
	t, ok := c.Type.(*ast.ArrayType)
	if !ok || t.Len != nil || ident(t.Elt) != "string" {
		return nil, false
	}
	items := []string{}
	for _, e := range c.Elts {
		s, ok := literal(e)
		if !ok {
			return nil, false
		}
		items = append(items, s)
	}
	return items, true
}

func enum(x ast.Expr, allowed string) (string, bool) {
	name := qualified(x, "config")
	if name != "" && strings.Contains(" "+allowed+" ", " "+name+" ") {
		return "config." + name, true
	}
	return "", false
}

func dictionary(x ast.Expr, loader bool) (map[string]any, bool) {
	c, ok := x.(*ast.CompositeLit)
	if !ok {
		return nil, false
	}
	m, ok := c.Type.(*ast.MapType)
	if !ok || ident(m.Key) != "string" {
		return nil, false
	}
	if loader {
		if qualified(m.Value, "config") != "Loader" {
			return nil, false
		}
	} else if ident(m.Value) != "string" {
		return nil, false
	}
	result := make(map[string]any)
	for _, item := range c.Elts {
		kv, ok := item.(*ast.KeyValueExpr)
		if !ok {
			return nil, false
		}
		k, ok := literal(kv.Key)
		if !ok || strings.IndexByte(k, 0) >= 0 {
			return nil, false
		}
		if _, dup := result[k]; dup {
			return nil, false
		}
		var v string
		if loader {
			v, ok = enum(kv.Value, "LoaderBase64 LoaderBinary LoaderCSS LoaderCopy LoaderDataURL LoaderEmpty LoaderFile LoaderGlobalCSS LoaderJS LoaderJSON LoaderJSX LoaderLocalCSS LoaderTS LoaderTSX LoaderText")
		} else {
			if !path.IsAbs(k) || path.Clean(k) != k || strings.Contains(k, "\\") {
				return nil, false
			}
			v, ok = goString(kv.Value)
		}
		if !ok {
			return nil, false
		}
		result[k] = bytesValue(v)
	}
	return result, true
}

func option(k string, x ast.Expr) (any, bool) {
	switch k {
	case "Mode":
		return enum(x, "ModeBundle ModePassThrough ModeConvertFormat")
	case "OutputFormat":
		return enum(x, "FormatPreserve FormatESModule FormatCommonJS FormatIIFE")
	case "Platform":
		return enum(x, "PlatformNode PlatformBrowser PlatformNeutral")
	case "AbsOutputFile", "AbsOutputDir", "AbsOutputBase", "PublicPath":
		s, ok := literal(x)
		return s, ok && (k == "PublicPath" || s == "" || path.IsAbs(s))
	case "MinifySyntax", "MinifyWhitespace", "MinifyIdentifiers", "TreeShaking":
		s := ident(x)
		return s == "true", s == "true" || s == "false"
	case "ExtensionOrder":
		return list(x)
	case "ExtensionToLoader":
		return dictionary(x, true)
	}
	return nil, false
}

// Keep the source enums and distinguish omitted fields from explicit false,
// empty slices and empty maps. Defaults belong to the comparison adapter.
func fields(c *ast.CompositeLit, accept func(string, ast.Expr) bool) string {
	seen := map[string]bool{}
	for _, item := range c.Elts {
		kv, ok := item.(*ast.KeyValueExpr)
		if !ok {
			return "unkeyed field"
		}
		k := ident(kv.Key)
		if k == "" || seen[k] || !accept(k, kv.Value) {
			return "unsupported field or value: " + k
		}
		seen[k] = true
	}
	return ""
}

func (row *check) arguments(x ast.Expr) string {
	c, ok := x.(*ast.CompositeLit)
	if !ok || ident(c.Type) != "bundled" {
		return "nonliteral bundle"
	}
	row.Options = map[string]any{}
	optionError := ""
	reason := fields(c, func(k string, v ast.Expr) bool {
		var valid bool
		switch k {
		case "files":
			row.Files, valid = dictionary(v, false)
		case "entryPaths":
			row.EntryPaths, valid = list(v)
		case "expectedScanLog":
			row.ExpectedScanLog, valid = literal(v)
		case "expectedCompileLog":
			row.ExpectedCompileLog, valid = literal(v)
		case "absWorkingDir":
			row.AbsWorkingDir, valid = literal(v)
			valid = valid && (row.AbsWorkingDir == "" || path.IsAbs(row.AbsWorkingDir))
		case "options":
			o, isLiteral := v.(*ast.CompositeLit)
			if !isLiteral || qualified(o.Type, "config") != "Options" {
				return false
			}
			optionError = fields(o, func(field string, x ast.Expr) bool {
				value, ok := option(field, x)
				if ok {
					row.Options[field] = value
				}
				return ok
			})
			valid = optionError == ""
		}
		return valid
	})
	if optionError != "" {
		return "options: " + optionError
	}
	if reason != "" {
		return reason
	}
	if row.ExpectedScanLog != "" || row.ExpectedCompileLog != "" {
		return "nonempty scan or compile log"
	}
	if row.Files == nil || len(row.EntryPaths) == 0 {
		return "missing files or entry paths"
	}
	for _, entry := range row.EntryPaths {
		if entry == "" || strings.IndexByte(entry, 0) >= 0 {
			return "invalid entry path"
		}
	}
	return ""
}

type source struct {
	file    string
	tree    *ast.File
	imports bool
}
type suite struct {
	name        string
	declaration *ast.Ident
}

func imports(tree *ast.File) bool {
	known := map[string]string{"testing": "testing", "config": "github.com/evanw/esbuild/internal/config"}
	for _, imp := range tree.Imports {
		p, ok := literal(imp.Path)
		if !ok || imp.Name != nil {
			return false
		}
		id := path.Base(p)
		if expected, must := known[id]; must {
			if p != expected {
				return false
			}
			delete(known, id)
		} else if id == "testing" || id == "config" {
			return false
		}
	}
	return len(known) == 0
}

func suites(sources []source) map[string]suite {
	result := map[string]suite{}
	for _, src := range sources {
		for _, decl := range src.tree.Decls {
			d, ok := decl.(*ast.GenDecl)
			if !ok || d.Tok != token.VAR {
				continue
			}
			for _, spec := range d.Specs {
				v := spec.(*ast.ValueSpec)
				if len(v.Names) != 1 || len(v.Values) != 1 || v.Type != nil {
					continue
				}
				c, ok := v.Values[0].(*ast.CompositeLit)
				if !ok || ident(c.Type) != "suite" || len(c.Elts) != 1 {
					continue
				}
				kv, ok := c.Elts[0].(*ast.KeyValueExpr)
				if !ok || ident(kv.Key) != "name" {
					continue
				}
				name, ok := literal(kv.Value)
				if !ok || name == "" {
					continue
				}
				id := v.Names[0]
				if _, dup := result[id.Name]; dup {
					fail("duplicate suite declaration")
				}
				result[id.Name] = suite{name, id}
			}
		}
	}
	// A suite receiver can be declared in another test file. Invalidate
	// a binding used as anything but the receiver of the known helpers.
	for _, src := range sources {
		allowed := map[*ast.Ident]bool{}
		ast.Inspect(src.tree, func(n ast.Node) bool {
			if call, ok := n.(*ast.CallExpr); ok {
				if sel, ok := call.Fun.(*ast.SelectorExpr); ok {
					switch sel.Sel.Name {
					case "expectBundled", "expectBundledUnix", "expectBundledWindows":
						if id, ok := sel.X.(*ast.Ident); ok {
							allowed[id] = true
						}
					}
				}
			}
			if id, ok := n.(*ast.Ident); ok && !allowed[id] {
				s, known := result[id.Name]
				if known && id != s.declaration && (id.Obj == nil || id.Obj == s.declaration.Obj) {
					delete(result, id.Name)
				}
			}
			return true
		})
	}
	return result
}

func (row *check) extract(src source, fn *ast.FuncDecl, suites map[string]suite, expected map[snapshot]string) string {
	if !src.imports {
		return "unverified imports"
	}
	if fn.Body == nil || len(fn.Body.List) != 1 || fn.Type.TypeParams != nil || fn.Type.Results != nil || len(fn.Type.Params.List) != 1 {
		return "not a single fixture statement"
	}
	param := fn.Type.Params.List[0]
	typ, ok := param.Type.(*ast.StarExpr)
	if !ok || len(param.Names) != 1 || qualified(typ.X, "testing") != "T" || param.Names[0].Name != "t" {
		return "unsupported test signature"
	}
	stmt, ok := fn.Body.List[0].(*ast.ExprStmt)
	if !ok {
		return "not a direct call"
	}
	call, ok := stmt.X.(*ast.CallExpr)
	if !ok || len(call.Args) != 2 || call.Ellipsis.IsValid() || ident(call.Args[0]) != "t" {
		return "unsupported helper arguments"
	}
	sel, ok := call.Fun.(*ast.SelectorExpr)
	if !ok {
		return "unknown helper"
	}
	row.Helper = sel.Sel.Name
	if row.Helper != "expectBundled" && row.Helper != "expectBundledUnix" {
		return "no supported Unix helper"
	}
	id, ok := sel.X.(*ast.Ident)
	if !ok {
		return "indirect suite"
	}
	s, ok := suites[id.Name]
	if !ok || (id.Obj != nil && id.Obj != s.declaration.Obj) {
		return "unknown or mutable suite"
	}
	row.Suite = s.name
	if reason := row.arguments(call.Args[1]); reason != "" {
		return reason
	}
	value, ok := expected[snapshot{row.Suite, row.Name}]
	row.Expected = bytesValue(value)
	if !ok {
		return "missing suite snapshot"
	}
	return ""
}

func main() {
	if len(os.Args) != 2 {
		fail("usage: upstream-bundles <upstream root>")
	}
	root := os.Args[1]
	internal := filepath.Join(root, "internal")
	if info, err := os.Lstat(internal); err != nil || !info.IsDir() {
		fail("expected a regular internal directory")
	}
	dir := filepath.Join(root, directory)
	var sources []source
	shadowed := false
	for _, entry := range dirEntries(dir) {
		name := entry.Name()
		if !strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(token.NewFileSet(), name, read(dir, name), 0)
		if err != nil || f.Name.Name != "bundler_tests" {
			fail("invalid bundler test file %s", name)
		}
		for _, id := range []string{"true", "false", "string", "testing", "config"} {
			if f.Scope.Lookup(id) != nil {
				shadowed = true
			}
		}
		sources = append(sources, source{directory + "/" + name, f, imports(f)})
	}
	expected := snapshots(filepath.Join(dir, "snapshots"))
	groups := suites(sources)
	result := report{len(expected), []check{}, []pending{}}
	names := map[string]bool{}
	for _, src := range sources {
		for _, decl := range src.tree.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if !ok || fn.Recv != nil || !strings.HasPrefix(fn.Name.Name, "Test") || fn.Name.Name == "TestMain" {
				continue
			}
			name := fn.Name.Name
			if names[name] {
				fail("duplicate test name %s", name)
			}
			names[name] = true
			row := check{ID: src.file + "/" + name, Name: name}
			if shadowed {
				result.Pending = append(result.Pending, pending{row.ID, "shadowed package or builtin binding"})
				continue
			}
			if reason := row.extract(src, fn, groups, expected); reason != "" {
				result.Pending = append(result.Pending, pending{row.ID, reason})
			} else {
				result.Checks = append(result.Checks, row)
			}
		}
	}
	for key := range expected {
		if !names[key.name] {
			fail("snapshot has no test in suite %s", key.suite)
		}
	}
	if err := json.NewEncoder(os.Stdout).Encode(result); err != nil {
		fail("cannot write inventory")
	}
}
