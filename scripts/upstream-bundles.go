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
	"regexp"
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
	EntryPathsAdvanced                  []map[string]any `json:",omitempty"`
	AbsWorkingDir                       string
	Options                             map[string]any
	Expected                            any
	ExpectedScanLog, ExpectedCompileLog string
	DebugLogs                           *bool `json:",omitempty"`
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

var globalPart = regexp.MustCompile(`^[$_a-zA-Z][$_a-zA-Z0-9]*$`)

// These are internal matchers. Exact package names have no implicit
// subpath wildcard, and pre-resolution rules need not have a post rule.
func externalSettings(x ast.Expr) (any, bool) {
	c, ok := x.(*ast.CompositeLit)
	if !ok || qualified(c.Type, "config") != "ExternalSettings" {
		return nil, false
	}
	result := map[string]any{}
	valid := fields(c, func(phase string, v ast.Expr) bool {
		m, ok := v.(*ast.CompositeLit)
		if !ok || (phase != "PreResolve" && phase != "PostResolve") || qualified(m.Type, "config") != "ExternalMatchers" {
			return false
		}
		match := map[string]any{}
		result[phase] = match
		return fields(m, func(k string, v ast.Expr) bool {
			entries, ok := v.(*ast.CompositeLit)
			if !ok {
				return false
			}
			switch k {
			case "Exact":
				t, ok := entries.Type.(*ast.MapType)
				if !ok || ident(t.Key) != "string" || ident(t.Value) != "bool" {
					return false
				}
				names := []string{}
				seen := map[string]bool{}
				for _, e := range entries.Elts {
					kv, ok := e.(*ast.KeyValueExpr)
					if !ok || ident(kv.Value) != "true" {
						return false
					}
					name, ok := literal(kv.Key)
					if !ok || seen[name] {
						return false
					}
					names = append(names, name)
					seen[name] = true
				}
				match[k] = names
			case "Patterns":
				t, ok := entries.Type.(*ast.ArrayType)
				if !ok || t.Len != nil || qualified(t.Elt, "config") != "WildcardPattern" {
					return false
				}
				patterns := []map[string]string{}
				for _, e := range entries.Elts {
					p, ok := e.(*ast.CompositeLit)
					if !ok || p.Type != nil {
						return false
					}
					pattern := map[string]string{}
					if fields(p, func(k string, v ast.Expr) bool {
						s, ok := literal(v)
						pattern[k] = s
						return ok && (k == "Prefix" || k == "Suffix")
					}) != "" {
						return false
					}
					patterns = append(patterns, pattern)
				}
				match[k] = patterns
			default:
				return false
			}
			return true
		}) == ""
	})
	return result, valid == ""
}

// Never evaluate a call. Require the complete helper declaration from
// the pinned source, including the engine and the actual version operand.
const esHelper = `func es(version int) compat.JSFeature {
	return compat.UnsupportedJSFeatures(map[compat.Engine]compat.Semver{
		compat.ES: {Parts: []int{version}},
	})
}`

var jsFlags = map[string]string{
	"ArbitraryModuleNamespaceNames": "arbitrary-module-namespace-names", "Arrow": "arrow",
	"AsyncAwait": "async-await", "TopLevelAwait": "top-level-await", "AsyncGenerator": "async-generator",
	"ClassField": "class-field", "ClassStaticField": "class-static-field",
	"ClassPrivateAccessor": "class-private-accessor", "ClassPrivateBrandCheck": "class-private-brand-check",
	"ClassPrivateField": "class-private-field", "ClassPrivateMethod": "class-private-method",
	"ClassPrivateStaticAccessor": "class-private-static-accessor", "ClassPrivateStaticField": "class-private-static-field",
	"ClassPrivateStaticMethod": "class-private-static-method", "ConstAndLet": "const-and-let",
	"Decorators": "decorators", "DynamicImport": "dynamic-import", "ForAwait": "for-await",
	"ImportMeta": "import-meta", "InlineScript": "inline-script", "LogicalAssignment": "logical-assignment",
	"ObjectExtensions": "object-extensions", "OptionalChain": "optional-chain", "TemplateLiteral": "template-literal", "Using": "using",
}

// The pinned compat.CSSFeature constants use a separate bit set. Accept
// only the direct equivalents in the public CSS supported map.
var cssFlags = map[string]string{
	"ColorFunctions": "color-functions", "GradientDoublePosition": "gradient-double-position",
	"GradientInterpolation": "gradient-interpolation", "GradientMidpoints": "gradient-midpoints",
	"HWB": "hwb", "HexRGBA": "hex-rgba", "InlineStyle": "inline-style", "InsetProperty": "inset-property",
	"IsPseudoClass": "is-pseudo-class", "MediaRange": "media-range", "Modern_RGB_HSL": "modern-rgb-hsl",
	"Nesting": "nesting", "RebeccaPurple": "rebecca-purple",
}

func (src source) jsFeatures(x ast.Expr) (any, bool) {
	if c, ok := x.(*ast.CallExpr); ok {
		id, ok := c.Fun.(*ast.Ident)
		if !ok || id.Name != "es" || id.Obj != nil || !src.es || len(c.Args) != 1 || c.Ellipsis.IsValid() {
			return nil, false
		}
		n, ok := c.Args[0].(*ast.BasicLit)
		if ok && n.Kind == token.INT {
			switch n.Value {
			case "5", "2015", "2016", "2017", "2018", "2019", "2020", "2021", "2022", "2023", "2024", "2025":
				return "es" + n.Value, true
			}
		}
		return nil, false
	}
	return src.featureMask(x, jsFlags)
}

func (src source) featureMask(x ast.Expr, names map[string]string) (any, bool) {
	if !src.compat {
		return nil, false
	}
	flags := []string{}
	work := []ast.Expr{x}
	for len(work) > 0 {
		i := len(work) - 1
		e := work[i]
		work = work[:i]
		switch e := e.(type) {
		case *ast.ParenExpr:
			work = append(work, e.X)
		case *ast.BinaryExpr:
			if e.Op != token.OR {
				return nil, false
			}
			work = append(work, e.Y, e.X)
		case *ast.SelectorExpr:
			pkg, ok := e.X.(*ast.Ident)
			name := names[e.Sel.Name]
			if !ok || pkg.Obj != nil || pkg.Name != "compat" || name == "" {
				return nil, false
			}
			flags = append(flags, name)
		default:
			return nil, false
		}
	}
	return flags, len(flags) > 0
}

var outputExtension = regexp.MustCompile("^\\.[a-zA-Z0-9_.-]+$")

// A JSX factory may also be a constant or other internal expression.
// Only a non-empty dotted member path has an equivalent public option.
func jsxOptions(x ast.Expr) (any, bool) {
	c, ok := x.(*ast.CompositeLit)
	if !ok || qualified(c.Type, "config") != "JSXOptions" {
		return nil, false
	}
	result := map[string]any{}
	reason := fields(c, func(k string, v ast.Expr) bool {
		switch k {
		case "Factory", "Fragment":
			expr, ok := v.(*ast.CompositeLit)
			if !ok || qualified(expr.Type, "config") != "DefineExpr" || len(expr.Elts) != 1 {
				return false
			}
			part, ok := expr.Elts[0].(*ast.KeyValueExpr)
			if !ok || ident(part.Key) != "Parts" {
				return false
			}
			names, ok := list(part.Value)
			if !ok || len(names) == 0 || len(strings.Join(names, ".")) > 256 {
				return false
			}
			for _, name := range names {
				if !globalPart.MatchString(name) {
					return false
				}
			}
			result[k] = names
		case "Preserve", "AutomaticRuntime", "Development", "SideEffects":
			value := ident(v)
			if value != "true" && value != "false" {
				return false
			}
			result[k] = value == "true"
		default:
			return false
		}
		return true
	})
	return result, reason == "" && !(result["Preserve"] == true && result["AutomaticRuntime"] == true)
}

func singleField(x ast.Expr, name, key string) ast.Expr {
	c, ok := x.(*ast.CompositeLit)
	if !ok || qualified(c.Type, "config") != name || len(c.Elts) != 1 {
		return nil
	}
	kv, ok := c.Elts[0].(*ast.KeyValueExpr)
	if !ok || ident(kv.Key) != key {
		return nil
	}
	return kv.Value
}

// Preserve the literal Go spelling for the comparison adapter. Never run
// fixture code or compile a regular expression supplied by the fixture.
func (src source) propertyFilter(x ast.Expr) (any, bool) {
	call, ok := x.(*ast.CallExpr)
	if !src.stdRegexp || !ok || len(call.Args) != 1 || call.Ellipsis.IsValid() {
		return nil, false
	}
	sel, ok := call.Fun.(*ast.SelectorExpr)
	if !ok || sel.Sel.Name != "MustCompile" {
		return nil, false
	}
	pkg, ok := sel.X.(*ast.Ident)
	if !ok || pkg.Obj != nil || pkg.Name != "regexp" {
		return nil, false
	}
	pattern, ok := literal(call.Args[0])
	if ok {
		switch pattern {
		case "_", "x", "^_", "_$", ".", "^_.*_$":
			return pattern, true
		}
	}
	return nil, false
}

// Only recognize the imports used by the pinned constructors. The Go
// parser leaves unshadowed imported names unresolved (Obj == nil).
func (src source) definePackage(x ast.Expr, pkg, name string) bool {
	sel, ok := x.(*ast.SelectorExpr)
	if !ok || sel.Sel.Name != name || src.defineShadowed {
		return false
	}
	id, ok := sel.X.(*ast.Ident)
	if !ok || id.Name != pkg || id.Obj != nil {
		return false
	}
	found := false
	for _, imp := range src.tree.Imports {
		p, ok := literal(imp.Path)
		if !ok || imp.Name != nil {
			return false
		}
		if path.Base(p) == pkg {
			if found || p != "github.com/evanw/esbuild/internal/"+pkg {
				return false
			}
			found = true
		}
	}
	return found
}

// Only plain dotted paths have a lossless representation in the public
// define and pure options. Reject special roots that could parse as data.
func definePath(x ast.Expr) ([]string, bool) {
	parts, ok := list(x)
	if !ok || len(parts) == 0 || len(parts) > 64 {
		return nil, false
	}
	for _, p := range parts {
		if !globalPart.MatchString(p) {
			return nil, false
		}
	}
	switch parts[0] {
	case "import":
		if len(parts) < 2 || parts[1] != "meta" {
			return nil, false
		}
	case "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do", "else", "enum", "export", "extends", "false", "finally", "for", "function", "if", "in", "instanceof", "new", "null", "return", "super", "switch", "throw", "true", "try", "typeof", "var", "void", "while", "with":
		return nil, false
	}
	return parts, true
}

func (src source) defineConstant(x ast.Expr) (any, bool) {
	if src.definePackage(x, "js_ast", "ENullShared") {
		return nil, true
	}
	ptr, ok := x.(*ast.UnaryExpr)
	if !ok || ptr.Op != token.AND {
		return nil, false
	}
	c, ok := ptr.X.(*ast.CompositeLit)
	if !ok || len(c.Elts) != 1 {
		return nil, false
	}
	item, ok := c.Elts[0].(*ast.KeyValueExpr)
	if !ok || ident(item.Key) != "Value" {
		return nil, false
	}
	if src.definePackage(c.Type, "js_ast", "ENumber") {
		n, ok := item.Value.(*ast.BasicLit)
		if !ok || n.Kind != token.INT || len(n.Value) > 1 && n.Value[0] == '0' {
			return nil, false
		}
		value, err := strconv.ParseUint(n.Value, 10, 31)
		return value, err == nil
	}
	if src.definePackage(c.Type, "js_ast", "EString") {
		call, ok := item.Value.(*ast.CallExpr)
		if ok && len(call.Args) == 1 && !call.Ellipsis.IsValid() && src.definePackage(call.Fun, "helpers", "StringToUTF16") {
			return literal(call.Args[0])
		}
	}
	return nil, false
}

func (src source) defineData(x ast.Expr) (map[string]any, bool) {
	c, ok := x.(*ast.CompositeLit)
	if !ok || c.Type != nil || len(c.Elts) != 2 {
		return nil, false
	}
	item := map[string]any{}
	reason := fields(c, func(k string, v ast.Expr) bool {
		switch k {
		case "KeyParts":
			parts, ok := definePath(v)
			item[k] = parts
			return ok
		case "Flags":
			item["Pure"] = true
			return qualified(v, "config") == "CallCanBeUnwrappedIfUnused"
		case "DefineExpr":
			ptr, ok := v.(*ast.UnaryExpr)
			if !ok || ptr.Op != token.AND {
				return false
			}
			if parts := singleField(ptr.X, "DefineExpr", "Parts"); parts != nil {
				item["Parts"], ok = definePath(parts)
				return ok
			}
			item["Constant"], ok = src.defineConstant(singleField(ptr.X, "DefineExpr", "Constant"))
			return ok
		}
		return false
	})
	return item, reason == "" && item["KeyParts"] != nil
}

// Accept one straight-line local initialization followed immediately
// by its sole use as the address in Options.Defines. Do not execute the
// call or follow aliases, statements with side effects, or mutations.
func (src *source) localDefines(first, second ast.Stmt) bool {
	assign, ok := first.(*ast.AssignStmt)
	if !ok || assign.Tok != token.DEFINE || len(assign.Lhs) != 1 || len(assign.Rhs) != 1 {
		return false
	}
	local, ok := assign.Lhs[0].(*ast.Ident)
	if !ok || local.Obj == nil || local.Obj.Decl != assign {
		return false
	}
	switch local.Name {
	case "_", "t", "bundled", "string", "bool", "int", "true", "false", "es", "testing", "config", "compat", "regexp", "helpers", "js_ast":
		return false
	}
	uses := 0
	ast.Inspect(second, func(n ast.Node) bool {
		if id, ok := n.(*ast.Ident); ok && id.Obj == local.Obj {
			uses++
		}
		return true
	})
	if uses != 1 {
		return false
	}
	call, ok := assign.Rhs[0].(*ast.CallExpr)
	if !ok || qualified(call.Fun, "config") != "ProcessDefines" || len(call.Args) != 1 || call.Ellipsis.IsValid() {
		return false
	}
	table, ok := call.Args[0].(*ast.CompositeLit)
	if !ok || len(table.Elts) == 0 {
		return false
	}
	typ, ok := table.Type.(*ast.ArrayType)
	if !ok || typ.Len != nil || qualified(typ.Elt, "config") != "DefineData" {
		return false
	}
	seen := map[string]bool{}
	for _, e := range table.Elts {
		item, ok := src.defineData(e)
		if !ok {
			return false
		}
		path := strings.Join(item["KeyParts"].([]string), ".")
		// Public options can issue a warning for this alias that is
		// absent when the internal define table is supplied directly.
		if seen[path] || path == "process.env.NODE_ENV" && item["Parts"] != nil {
			return false
		}
		seen[path] = true
		src.defines = append(src.defines, item)
	}
	src.defineLocal = local.Obj
	return true
}

// Accept only a typed slice of keyed struct literals. Preserve omissions
// (Go zero values) and the original order of entries and path fragments.
func structSlice(x ast.Expr, pkg, name string, field func(string, ast.Expr) (any, bool)) ([]map[string]any, bool) {
	c, ok := x.(*ast.CompositeLit)
	if !ok {
		return nil, false
	}
	t, ok := c.Type.(*ast.ArrayType)
	if !ok || t.Len != nil || qualified(t.Elt, pkg) != name {
		return nil, false
	}
	items := []map[string]any{}
	for _, e := range c.Elts {
		item, ok := e.(*ast.CompositeLit)
		if !ok || item.Type != nil {
			return nil, false
		}
		props := map[string]any{}
		if fields(item, func(key string, value ast.Expr) bool {
			v, ok := field(key, value)
			props[key] = v
			return ok
		}) != "" {
			return nil, false
		}
		items = append(items, props)
	}
	return items, true
}

func pathTemplate(x ast.Expr, asset bool) (any, bool) {
	parts, ok := structSlice(x, "config", "PathTemplate", func(k string, v ast.Expr) (any, bool) {
		switch k {
		case "Data":
			// A literal bracket must not become an API placeholder.
			s, ok := literal(v)
			return s, ok && !strings.ContainsAny(s, "[]\\<>:\"|?*") && strings.IndexFunc(s, func(c rune) bool { return c < 32 }) < 0
		case "Placeholder":
			return enum(v, "DirPlaceholder NamePlaceholder HashPlaceholder ExtPlaceholder NoPlaceholder")
		}
		return nil, false
	})
	if !ok {
		return nil, false
	}
	var pattern strings.Builder
	for _, part := range parts {
		data, _ := part["Data"].(string)
		if asset && !assetData.MatchString(data) {
			return nil, false
		}
		pattern.WriteString(data)
		if name, _ := part["Placeholder"].(string); name != "" && name != "config.NoPlaceholder" {
			pattern.WriteByte('x')
		}
	}
	s := pattern.String()
	return parts, (len(parts) == 0 || s != "") && !strings.HasPrefix(s, "/") && !strings.Contains("/"+s+"/", "/../")
}

var assetData = regexp.MustCompile("^[a-zA-Z0-9_=./-]*$")

func packageAliases(x ast.Expr) (any, bool) {
	c, ok := x.(*ast.CompositeLit)
	if !ok {
		return nil, false
	}
	t, ok := c.Type.(*ast.MapType)
	if !ok || ident(t.Key) != "string" || ident(t.Value) != "string" {
		return nil, false
	}
	result := map[string]string{}
	for _, e := range c.Elts {
		kv, ok := e.(*ast.KeyValueExpr)
		if !ok {
			return nil, false
		}
		key, ok := literal(kv.Key)
		if !ok || key == "" || key[0] == '.' || path.IsAbs(key) || path.Clean(key) != key || strings.ContainsAny(key, "\\:\x00") {
			return nil, false
		}
		value, ok := literal(kv.Value)
		if !ok || value == "" || strings.IndexByte(value, 0) >= 0 {
			return nil, false
		}
		if _, duplicate := result[key]; duplicate {
			return nil, false
		}
		result[key] = value
	}
	return result, true
}

func advancedEntries(x ast.Expr) ([]map[string]any, bool) {
	return structSlice(x, "bundler", "EntryPoint", func(k string, v ast.Expr) (any, bool) {
		switch k {
		case "InputPath", "OutputPath":
			name, ok := literal(v)
			return name, ok && !strings.ContainsAny(name, "\\\x00")
		case "InputPathInFileNamespace":
			id, ok := v.(*ast.Ident)
			if !ok || id.Obj != nil {
				return nil, false
			}
			return id.Name == "true", id.Name == "true" || id.Name == "false"
		}
		return nil, false
	})
}

func (src source) option(k string, x ast.Expr) (any, bool) {
	switch k {
	case "DropLabels":
		names, ok := list(x)
		for _, name := range names {
			if strings.ContainsAny(name, ",\x00") {
				return nil, false
			}
		}
		return names, ok
	case "Defines":
		ptr, ok := x.(*ast.UnaryExpr)
		if !ok || ptr.Op != token.AND || src.defineLocal == nil {
			return nil, false
		}
		local, ok := ptr.X.(*ast.Ident)
		return src.defines, ok && local.Obj == src.defineLocal
	case "EntryPathTemplate", "AssetPathTemplate", "ChunkPathTemplate":
		return pathTemplate(x, k == "AssetPathTemplate")
	case "PackageAliases":
		return packageAliases(x)
	case "LegalComments":
		return enum(x, "LegalCommentsNone LegalCommentsInline LegalCommentsEndOfFile LegalCommentsLinkedWithComment LegalCommentsExternalWithoutComment")
	case "MangleProps", "ReserveProps":
		return src.propertyFilter(x)
	case "SourceMap":
		return enum(x, "SourceMapLinkedWithComment SourceMapExternalWithoutComment")
	case "MangleQuoted", "WriteToStdout", "NeedsMetafile":
		id, ok := x.(*ast.Ident)
		if !ok || id.Obj != nil {
			return nil, false
		}
		return id.Name == "true", id.Name == "true" || id.Name == "false"
	case "UnsupportedJSFeatures":
		return src.jsFeatures(x)
	case "UnsupportedCSSFeatures":
		return src.featureMask(x, cssFlags)
	case "OriginalTargetEnv":
		text, ok := literal(x)
		return text, ok && !strings.ContainsAny(text, "\x00\n\r")
	case "ExternalSettings":
		return externalSettings(x)
	case "GlobalName":
		names, ok := list(x)
		for _, name := range names {
			if !globalPart.MatchString(name) {
				return nil, false
			}
		}
		return names, ok && len(names) > 0
	case "JSX":
		return jsxOptions(x)
	case "TS":
		config := singleField(x, "TSOptions", "Config")
		choice := singleField(config, "TSConfig", "UseDefineForClassFields")
		value, ok := enum(choice, "True False")
		return map[string]bool{"UseDefineForClassFields": value == "config.True"}, ok
	case "OutputExtensionJS":
		s, ok := literal(x)
		return s, ok && outputExtension.MatchString(s)
	case "JSBanner":
		return literal(x)
	case "InjectPaths", "AbsNodePaths":
		paths, ok := list(x)
		for _, name := range paths {
			if !path.IsAbs(name) || strings.IndexByte(name, 0) >= 0 {
				return nil, false
			}
		}
		return paths, ok
	case "TSConfigPath":
		name, ok := literal(x)
		return name, ok && path.IsAbs(name) && strings.IndexByte(name, 0) < 0
	case "Mode":
		return enum(x, "ModeBundle ModePassThrough ModeConvertFormat")
	case "OutputFormat":
		return enum(x, "FormatPreserve FormatESModule FormatCommonJS FormatIIFE")
	case "Platform":
		return enum(x, "PlatformNode PlatformBrowser PlatformNeutral")
	case "AbsOutputFile", "AbsOutputDir", "AbsOutputBase", "PublicPath":
		s, ok := literal(x)
		return s, ok && (k == "PublicPath" || s == "" || path.IsAbs(s))
	case "MinifySyntax", "MinifyWhitespace", "MinifyIdentifiers", "TreeShaking", "ExternalPackages", "KeepNames", "CodeSplitting", "IgnoreDCEAnnotations":
		s := ident(x)
		return s == "true", s == "true" || s == "false"
	case "ExtensionOrder", "MainFields", "Conditions":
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

func (row *check) arguments(src source, x ast.Expr) string {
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
		case "entryPathsAdvanced":
			if !src.bundler {
				return false
			}
			row.EntryPathsAdvanced, valid = advancedEntries(v)
		case "debugLogs":
			id, ok := v.(*ast.Ident)
			if !ok || id.Obj != nil || (id.Name != "true" && id.Name != "false") {
				return false
			}
			debug := id.Name == "true"
			row.DebugLogs, valid = &debug, true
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
				value, ok := src.option(field, x)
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
	// A public raw tsconfig would displace a config file in the fixture.
	if row.Options["TS"] != nil {
		if row.Options["TSConfigPath"] != nil {
			return "overlapping TypeScript settings"
		}
		for file := range row.Files {
			if path.Base(file) == "tsconfig.json" || path.Base(file) == "jsconfig.json" {
				return "overlapping TypeScript settings"
			}
		}
	}
	if row.Options["WriteToStdout"] == true && (row.Options["AbsOutputFile"] != nil || row.Options["AbsOutputDir"] != nil) {
		return "incompatible stdout settings"
	}
	// This is a diagnostic label. Never derive a JS feature mask from
	// the string. For JS, accept only a matching, independently read mask.
	if label, ok := row.Options["OriginalTargetEnv"].(string); ok {
		mask := row.Options["UnsupportedJSFeatures"]
		js, version := mask.(string)
		css := row.Options["UnsupportedCSSFeatures"] != nil
		bundle := row.Options["Mode"] == "config.ModeBundle"
		pass := row.Options["Mode"] == "config.ModePassThrough"
		cssLabel := bundle && css && mask == nil
		esLabel := bundle && !css && version && strings.EqualFold(js, label)
		latest := (bundle || pass) && !css && mask == nil && strings.EqualFold(label, "esnext")
		if !cssLabel && !esLabel && !latest {
			return "unsupported target environment or mismatched mask"
		}
	}
	if row.Files == nil || len(row.EntryPaths)+len(row.EntryPathsAdvanced) == 0 {
		return "missing files or entry paths"
	}
	if row.EntryPaths == nil {
		row.EntryPaths = []string{}
	}
	for _, entry := range row.EntryPathsAdvanced {
		name, _ := entry["InputPath"].(string)
		if name == "" {
			return "invalid advanced entry path"
		}
		// The internal helper sets this flag for exact files. Restrict
		// explicit true to that same case instead of ignoring the flag.
		if entry["InputPathInFileNamespace"] == true {
			resolved := name
			if !path.IsAbs(name) {
				resolved = path.Join("/", row.AbsWorkingDir, name)
			}
			if _, ok := row.Files[path.Clean(resolved)]; !ok || strings.ContainsRune(name, '*') {
				return "unverified file entry"
			}
		}
	}
	for _, entry := range row.EntryPaths {
		if entry == "" || strings.IndexByte(entry, 0) >= 0 {
			return "invalid entry path"
		}
	}
	return ""
}

type source struct {
	file                string
	tree                *ast.File
	imports, compat, es bool
	defineLocal         *ast.Object
	defines             []map[string]any
	defineShadowed      bool
	stdRegexp, bundler  bool
}
type suite struct {
	name        string
	declaration *ast.Ident
}

// Go imports are file-local. Reject duplicate and ambiguous paths
// before accepting a package selector.
func hasImport(tree *ast.File, expected string) bool {
	found := false
	for _, imp := range tree.Imports {
		p, ok := literal(imp.Path)
		if !ok || imp.Name != nil {
			return false
		}
		if path.Base(p) == path.Base(expected) {
			if p != expected || found {
				return false
			}
			found = true
		}
	}
	return found
}

func hasCompat(tree *ast.File) bool {
	for _, imp := range tree.Imports {
		p, ok := literal(imp.Path)
		if ok && p == "github.com/evanw/esbuild/internal/compat" && imp.Name == nil {
			return true
		}
	}
	return false
}

func imports(tree *ast.File) bool {
	known := map[string]string{"testing": "testing", "config": "github.com/evanw/esbuild/internal/config"}
	for _, imp := range tree.Imports {
		p, ok := literal(imp.Path)
		if !ok || imp.Name != nil {
			return false
		}
		id := path.Base(p)
		if id == "es" || id == "compat" && p != "github.com/evanw/esbuild/internal/compat" {
			return false
		}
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

// ScanBundle and Compile use separate deferred logs. A fatal error
// stops the helper before it asks for an output snapshot. Only accept
// the compact, newline-terminated diagnostic format used by assertLog.
var diagnosticLine = regexp.MustCompile(`^(?:.+?: )??(ERROR|WARNING|DEBUG|NOTE): .+$`)

func logStatus(text string, debug bool) (fatal, ok bool) {
	if text == "" {
		return false, true
	}
	lines, ok := strings.CutSuffix(text, "\n")
	if !ok {
		return false, false
	}
	for i, line := range strings.Split(lines, "\n") {
		match := diagnosticLine.FindStringSubmatch(line)
		if match == nil || i == 0 && match[1] == "NOTE" || match[1] == "DEBUG" && !debug {
			return false, false
		}
		fatal = fatal || match[1] == "ERROR"
	}
	return fatal, true
}

func (row *check) extract(src source, fn *ast.FuncDecl, suites map[string]suite, expected map[snapshot]string) string {
	if !src.imports {
		return "unverified imports"
	}
	if fn.Body == nil || len(fn.Body.List) == 0 || len(fn.Body.List) > 2 || fn.Type.TypeParams != nil || fn.Type.Results != nil || len(fn.Type.Params.List) != 1 {
		return "not a single fixture statement"
	}
	param := fn.Type.Params.List[0]
	typ, ok := param.Type.(*ast.StarExpr)
	if !ok || len(param.Names) != 1 || qualified(typ.X, "testing") != "T" || param.Names[0].Name != "t" {
		return "unsupported test signature"
	}
	last := len(fn.Body.List) - 1
	if last != 0 && !src.localDefines(fn.Body.List[0], fn.Body.List[last]) {
		return "unsupported fixture initialization"
	}
	stmt, ok := fn.Body.List[last].(*ast.ExprStmt)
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
	if reason := row.arguments(src, call.Args[1]); reason != "" {
		return reason
	}
	if src.defineLocal != nil && row.Options["Defines"] == nil {
		return "unused defines"
	}
	value, ok := expected[snapshot{row.Suite, row.Name}]
	debug := row.DebugLogs != nil && *row.DebugLogs
	scanFatal, scanOK := logStatus(row.ExpectedScanLog, debug)
	compileFatal, compileOK := logStatus(row.ExpectedCompileLog, debug)
	if !scanOK || !compileOK || scanFatal && row.ExpectedCompileLog != "" {
		return "invalid or unreachable diagnostic log"
	}
	if scanFatal || compileFatal {
		if ok {
			return "unexpected snapshot after error"
		}
		return ""
	}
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
	defineShadowed := false
	regexpShadowed := false
	bundlerShadowed := false
	hasES := false
	esBindings := 0
	for _, entry := range dirEntries(dir) {
		name := entry.Name()
		if !strings.HasSuffix(name, "_test.go") {
			continue
		}
		set := token.NewFileSet()
		data := read(dir, name)
		f, err := parser.ParseFile(set, name, data, 0)
		if err != nil || f.Name.Name != "bundler_tests" {
			fail("invalid bundler test file %s", name)
		}
		for _, id := range []string{"true", "false", "string", "bool", "int", "testing", "config", "compat"} {
			if f.Scope.Lookup(id) != nil {
				shadowed = true
			}
		}
		if f.Scope.Lookup("js_ast") != nil || f.Scope.Lookup("helpers") != nil {
			defineShadowed = true
		}
		if f.Scope.Lookup("bundler") != nil {
			bundlerShadowed = true
		}
		if f.Scope.Lookup("regexp") != nil {
			regexpShadowed = true
		}
		src := source{file: directory + "/" + name, tree: f, imports: imports(f), compat: hasCompat(f)}
		for _, d := range f.Decls {
			if fn, ok := d.(*ast.FuncDecl); ok && fn.Recv == nil && fn.Name.Name == "es" {
				esBindings++
				if name == "bundler_test.go" && src.imports && src.compat && string(data[set.PositionFor(fn.Pos(), false).Offset:set.PositionFor(fn.End(), false).Offset]) == esHelper {
					hasES = true
				}
			} else if decl, ok := d.(*ast.GenDecl); ok {
				for _, spec := range decl.Specs {
					switch v := spec.(type) {
					case *ast.ValueSpec:
						for _, id := range v.Names {
							if id.Name == "es" {
								esBindings++
							}
						}
					case *ast.TypeSpec:
						if v.Name.Name == "es" {
							esBindings++
						}
					}
				}
			}
		}
		sources = append(sources, src)
	}
	expected := snapshots(filepath.Join(dir, "snapshots"))
	groups := suites(sources)
	result := report{len(expected), []check{}, []pending{}}
	names := map[string]bool{}
	for _, src := range sources {
		src.es = hasES && esBindings == 1
		src.defineShadowed = defineShadowed
		src.stdRegexp = !regexpShadowed && hasImport(src.tree, "regexp")
		src.bundler = !bundlerShadowed && hasImport(src.tree, "github.com/evanw/esbuild/internal/bundler")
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
