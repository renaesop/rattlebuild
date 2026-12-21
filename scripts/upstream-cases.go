// Read test literals with Go's standard library. No esbuild code is linked.
package main

import (
	"encoding/json"
	"fmt"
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
	ID          string
	Helper      string
	Input       string
	Expected    string
	Target      int      `json:",omitempty"`
	CSS         string   `json:",omitempty"`
	Unsupported []string `json:",omitempty"`
	Log         string
	Surrogate   *uint16     `json:",omitempty"`
	JSX         *jsxOptions `json:",omitempty"`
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
	return ok && id.Name == pkg && id.Obj == nil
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
	case "expectPrinted", "expectPrintedMinify", "expectPrintedMangle", "expectPrintedMangleMinify", "expectPrintedLocal":
		return true
	}
	return false
}

// Only count direct statements or a fully expanded fixture. For a named configuration,
// resolve its actual local declaration and require every other use of the
// binding to pass its value to one of the same helpers. This rules out
// reassignment, field mutation, address-taking, and aliases even in branches.
func fixedArgument(body *ast.BlockStmt, call *ast.CallExpr, slot int, accepts func(*ast.CallExpr) bool, expanded bool) ast.Expr {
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
	if !direct && !expanded || !declared || named && declaration.End() > call.Pos() {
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

// Evaluate only direct fixture statements made from string constants. Use
// object identity for shadowing, and give up on a block at unknown control
// flow, writes through aliases, helper variables, or indirect calls.
// Only the range index can supply an integer formatting argument.
// In particular, a numeric-looking string is still a string in Go.
type fixtureValue struct {
	text    string
	isIndex bool
	isRune  bool
	index   int
}

type bindings map[*ast.Object]fixtureValue

func (env bindings) text(expr ast.Expr) (string, bool) {
	switch x := expr.(type) {
	case *ast.Ident:
		v, ok := env[x.Obj]
		return v.text, ok && !v.isIndex
	case *ast.ParenExpr:
		return env.text(x.X)
	case *ast.CallExpr:
		// Bound allocation before expanding repeated substitutions. Only
		// literal search and replacement strings are supported.
		if qualified(x, "strings", "ReplaceAll") && len(x.Args) == 3 && !x.Ellipsis.IsValid() {
			input, a := env.text(x.Args[0])
			old, b := literal(x.Args[1])
			next, c := literal(x.Args[2])
			if !a || !b || !c || old == "" || len(input) > 262144 || len(next) > 262144 {
				return "", false
			}
			count := strings.Count(input, old)
			if len(next) > len(old) && count > (262144-len(input))/(len(next)-len(old)) {
				return "", false
			}
			return strings.ReplaceAll(input, old, next), true
		}
		if qualified(x, "fmt", "Sprintf") && len(x.Args) == 2 && !x.Ellipsis.IsValid() {
			format, a := env.text(x.Args[0])
			if id, ok := x.Args[1].(*ast.Ident); ok && env[id.Obj].isIndex {
				// Width and conversion are fixed. Never evaluate an arbitrary
				// Go formatting program or a dynamic allocation size.
				verb := "%08X"
				if env[id.Obj].isRune {
					verb = "%04x"
				}
				if a && strings.Count(format, "%") == 1 && strings.Contains(format, verb) && len(format) <= 262136 {
					return fmt.Sprintf(format, env[id.Obj].index), true
				}
				return "", false
			}
			value, b := env.text(x.Args[1])
			if a && b && strings.Count(format, "%") == 1 && strings.Contains(format, "%s") && len(format)+len(value) <= 262144 {
				return strings.Replace(format, "%s", value, 1), true
			}
			return "", false
		}
		return literal(expr)
	case *ast.BinaryExpr:
		if x.Op == token.ADD {
			left, a := env.text(x.X)
			right, b := env.text(x.Y)
			if a && b && len(left)+len(right) <= 262144 {
				return left + right, true
			}
		}
	default:
		return literal(expr)
	}
	return "", false
}

// Map only whole, statically known JSFeature expressions. Dropping one
// operand of a bitmask would silently run a different comparison.
func jsUnsupported(n ast.Expr) []string {
	switch x := n.(type) {
	case *ast.ParenExpr:
		return jsUnsupported(x.X)
	case *ast.BinaryExpr:
		if x.Op == token.OR {
			a, b := jsUnsupported(x.X), jsUnsupported(x.Y)
			if len(a) > 0 && len(b) > 0 {
				return append(a, b...)
			}
		}
	case *ast.SelectorExpr:
		if id, ok := x.X.(*ast.Ident); ok && id.Name == "compat" && id.Obj == nil {
			name := map[string]string{
				"TopLevelAwait": "top-level-await", "ImportAssertions": "import-assertions", "ImportAttributes": "import-attributes",
				"AsyncAwait": "async-await", "AsyncGenerator": "async-generator", "ForAwait": "for-await", "Generator": "generator",
				"Decorators": "decorators", "ClassField": "class-field", "ClassStaticField": "class-static-field",
				"ClassPrivateField": "class-private-field", "ClassPrivateStaticField": "class-private-static-field",
				"ConstAndLet": "const-and-let",
			}[x.Sel.Name]
			if name != "" {
				return []string{name}
			}
		}
	}
	return nil
}

func cssUnsupported(n ast.Expr) string {
	if x, ok := n.(*ast.UnaryExpr); ok && x.Op == token.XOR {
		if cast, ok := x.X.(*ast.CallExpr); ok && qualified(cast, "compat", "CSSFeature") && len(cast.Args) == 1 {
			if v, ok := cast.Args[0].(*ast.BasicLit); ok && v.Kind == token.INT && v.Value == "0" {
				return "all"
			}
		}
	}
	if sel, ok := n.(*ast.SelectorExpr); ok {
		if pkg, ok := sel.X.(*ast.Ident); ok && pkg.Name == "compat" && pkg.Obj == nil {
			return map[string]string{"Nesting": "nesting", "HexRGBA": "hex-rgba", "ColorFunctions": "color-functions",
				"GradientDoublePosition": "gradient-double-position", "GradientInterpolation": "gradient-interpolation",
				"GradientMidpoints": "gradient-midpoints"}[sel.Sel.Name]
		}
	}
	return ""
}

func lowerCall(c *ast.CallExpr) bool {
	id, ok := c.Fun.(*ast.Ident)
	return ok && id.Name == "expectPrintedLowerUnsupported" && (id.Obj == nil || id.Obj.Kind == ast.Fun) && len(c.Args) == 5
}

func stringSlice(expr ast.Expr) ([]string, bool) {
	value, ok := expr.(*ast.CompositeLit)
	if !ok || len(value.Elts) == 0 || len(value.Elts) > 256 {
		return nil, false
	}
	typ, ok := value.Type.(*ast.ArrayType)
	if !ok || typ.Len != nil {
		return nil, false
	}
	name, ok := typ.Elt.(*ast.Ident)
	if !ok || name.Name != "string" || name.Obj != nil {
		return nil, false
	}
	var out []string
	for _, el := range value.Elts {
		s, ok := literal(el)
		if !ok {
			return nil, false
		}
		out = append(out, s)
	}
	return out, true
}

// Expand bounded integer loops whose entire body is one guarded call
// with literal format strings. Evaluate the Go fixture, never JS escapes.
func integerTable(loop *ast.ForStmt) (*ast.CallExpr, []*ast.CallExpr) {
	init, ok := loop.Init.(*ast.AssignStmt)
	if !ok || init.Tok != token.DEFINE || len(init.Lhs) != 1 || len(init.Rhs) != 1 {
		return nil, nil
	}
	counter, ok := init.Lhs[0].(*ast.Ident)
	if !ok || counter.Obj == nil {
		return nil, nil
	}
	isCounter := func(n ast.Expr) bool {
		id, ok := n.(*ast.Ident)
		return ok && id.Obj == counter.Obj
	}
	number := func(n ast.Expr) int {
		if v, ok := n.(*ast.BasicLit); ok {
			if v.Kind == token.INT {
				if i, err := strconv.ParseUint(v.Value, 0, 16); err == nil {
					return int(i)
				}
			} else if v.Kind == token.CHAR {
				if s, err := strconv.Unquote(v.Value); err == nil && len(s) == 1 {
					return int(s[0])
				}
			}
		}
		return -1
	}
	cond, ok := loop.Cond.(*ast.BinaryExpr)
	if !ok || cond.Op != token.LSS || !isCounter(cond.X) {
		return nil, nil
	}
	start, limit := number(init.Rhs[0]), number(cond.Y)
	step, ok := loop.Post.(*ast.IncDecStmt)
	if !ok || step.Tok != token.INC || !isCounter(step.X) || start < 0 || limit > 256 || limit <= start || len(loop.Body.List) != 1 {
		return nil, nil
	}
	guard, ok := loop.Body.List[0].(*ast.IfStmt)
	if !ok || guard.Init != nil || guard.Else != nil || len(guard.Body.List) != 1 {
		return nil, nil
	}
	excluded := map[int]bool{}
	var readGuard func(ast.Expr) bool
	readGuard = func(q ast.Expr) bool {
		test, ok := q.(*ast.BinaryExpr)
		if !ok {
			return false
		}
		if test.Op == token.LAND {
			return readGuard(test.X) && readGuard(test.Y)
		}
		v := number(test.Y)
		if test.Op != token.NEQ || !isCounter(test.X) || v < 0 {
			return false
		}
		excluded[v] = true
		return true
	}
	if !readGuard(guard.Cond) {
		return nil, nil
	}
	stmt, ok := guard.Body.List[0].(*ast.ExprStmt)
	if !ok {
		return nil, nil
	}
	call, ok := stmt.X.(*ast.CallExpr)
	if !ok || len(call.Args) < 2 {
		return nil, nil
	}
	var out []*ast.CallExpr
	for i := start; i < limit; i++ {
		if excluded[i] {
			continue
		}
		copyCall := *call
		copyCall.Args = append([]ast.Expr(nil), call.Args...)
		for j, arg := range call.Args[1:] {
			format, ok := arg.(*ast.CallExpr)
			if !ok || !qualified(format, "fmt", "Sprintf") || len(format.Args) != 2 || !isCounter(format.Args[1]) {
				return nil, nil
			}
			pattern, ok := literal(format.Args[0])
			if !ok || strings.Count(pattern, "%") != 1 || !(strings.Contains(pattern, "%c") || strings.Contains(pattern, "%02X")) {
				return nil, nil
			}
			copyCall.Args[j+1] = &ast.BasicLit{Kind: token.STRING, Value: strconv.Quote(fmt.Sprintf(pattern, i))}
		}
		out = append(out, &copyCall)
	}
	return call, out
}

// Accept only local, unconditionally invoked assertion wrappers. Every
// use of the function variable must be the callee of a direct statement
// in the same block. A captured, reassigned or conditional wrapper cannot
// contribute even the calls that precede its first unsupported use.
type wrapper struct {
	params    []*ast.Object
	assertion *ast.CallExpr
	expanded  []*ast.CallExpr
	bytes     int
}

func directWrapper(body *ast.BlockStmt, name *ast.Ident, fn *ast.FuncLit) *wrapper {
	if fn.Type.Results != nil || fn.Type.TypeParams != nil || len(fn.Body.List) < 1 || len(fn.Body.List) > 2 {
		return nil
	}
	var params []*ast.Object
	for _, field := range fn.Type.Params.List {
		typ, ok := field.Type.(*ast.Ident)
		if !ok || typ.Name != "string" || typ.Obj != nil || len(field.Names) == 0 {
			return nil
		}
		for _, param := range field.Names {
			if param.Obj == nil || param.Name == "_" || len(params) > 0 && params[0].Name == param.Name {
				return nil
			}
			params = append(params, param.Obj)
		}
	}
	if len(params) != 2 {
		return nil
	}
	stmt, ok := fn.Body.List[len(fn.Body.List)-1].(*ast.ExprStmt)
	if !ok {
		return nil
	}
	call, ok := stmt.X.(*ast.CallExpr)
	if !ok || call.Ellipsis.IsValid() || len(call.Args) < 3 {
		return nil
	}
	expect, ok := call.Fun.(*ast.Ident)
	if !ok || expect.Obj != nil && expect.Obj.Kind != ast.Fun || !strings.HasPrefix(expect.Name, "expect") {
		return nil
	}
	test, ok := call.Args[0].(*ast.Ident)
	if !ok || test.Obj == nil {
		return nil
	}
	field, ok := test.Obj.Decl.(*ast.Field)
	if !ok {
		return nil
	}
	ptr, ok := field.Type.(*ast.StarExpr)
	if !ok {
		return nil
	}
	sel, ok := ptr.X.(*ast.SelectorExpr)
	if !ok || sel.Sel.Name != "T" {
		return nil
	}
	pkg, ok := sel.X.(*ast.Ident)
	if !ok || pkg.Name != "testing" || pkg.Obj != nil {
		return nil
	}
	if len(fn.Body.List) == 2 {
		stmt, ok := fn.Body.List[0].(*ast.ExprStmt)
		if !ok {
			return nil
		}
		mark, ok := stmt.X.(*ast.CallExpr)
		if !ok || len(mark.Args) != 0 {
			return nil
		}
		method, ok := mark.Fun.(*ast.SelectorExpr)
		if !ok || method.Sel.Name != "Helper" {
			return nil
		}
		recv, ok := method.X.(*ast.Ident)
		if !ok || recv.Obj != test.Obj {
			return nil
		}
	}
	uses := map[*ast.Ident]bool{name: true}
	for _, stmt := range body.List {
		if expr, ok := stmt.(*ast.ExprStmt); ok {
			if invoke, ok := expr.X.(*ast.CallExpr); ok {
				if id, ok := invoke.Fun.(*ast.Ident); ok && id.Obj == name.Obj && id.Pos() > fn.End() {
					uses[id] = true
				}
			}
		}
	}
	valid := len(uses) > 1 && len(uses) <= 257
	ast.Inspect(body, func(n ast.Node) bool {
		if id, ok := n.(*ast.Ident); ok && id.Obj == name.Obj && !uses[id] {
			valid = false
		}
		return valid
	})
	if !valid {
		return nil
	}
	return &wrapper{params: params, assertion: call}
}

func (w *wrapper) invoke(env bindings, call *ast.CallExpr) bool {
	if call.Ellipsis.IsValid() || len(call.Args) != len(w.params) {
		return false
	}
	inner := bindings{}
	for k, v := range env {
		inner[k] = v
	}
	for i, arg := range call.Args {
		value, ok := env.text(arg)
		if !ok || len(value) > 262144 {
			return false
		}
		inner[w.params[i]] = fixtureValue{text: value}
	}
	copyCall := *w.assertion
	copyCall.Args = append([]ast.Expr(nil), copyCall.Args...)
	for i, arg := range copyCall.Args {
		if i == 0 {
			continue
		}
		if num, ok := arg.(*ast.BasicLit); ok && num.Kind == token.INT {
			continue
		}
		text, ok := inner.text(arg)
		if !ok || len(text) > 262144 || w.bytes+len(text) > 4194304 {
			return false
		}
		w.bytes += len(text)
		copyCall.Args[i] = &ast.BasicLit{Kind: token.STRING, Value: strconv.Quote(text)}
	}
	w.expanded = append(w.expanded, &copyCall)
	return true
}

// Go's WTF-8 decoder agrees with UTF-8 for a single well-formed scalar.
// Don't emulate decoding lone surrogates or selecting from longer inputs.
func decodedRune(x *ast.AssignStmt, env bindings) bool {
	if len(x.Lhs) != 2 || len(x.Rhs) != 1 || x.Tok != token.DEFINE {
		return false
	}
	id, a := x.Lhs[0].(*ast.Ident)
	blank, b := x.Lhs[1].(*ast.Ident)
	call, c := x.Rhs[0].(*ast.CallExpr)
	if !a || id.Obj == nil || !b || blank.Name != "_" || !c || !qualified(call, "helpers", "DecodeWTF8Rune") || len(call.Args) != 1 || call.Ellipsis.IsValid() {
		return false
	}
	s, ok := env.text(call.Args[0])
	if !ok || s == "" || !utf8.ValidString(s) {
		return false
	}
	r, n := utf8.DecodeRuneInString(s)
	if n != len(s) {
		return false
	}
	env[id.Obj] = fixtureValue{isIndex: true, isRune: true, index: int(r)}
	return true
}

// The loop variable and all assignments inside the loop must be local.
// Commit the expansion only after every iteration is known to be valid.
func fixtures(body *ast.BlockStmt, env bindings, inLoop bool) (map[*ast.CallExpr][]*ast.CallExpr, bool) {
	out := make(map[*ast.CallExpr][]*ast.CallExpr)
	local := make(map[*ast.Object]bool)
	slices := make(map[*ast.Object][]string)
	wrappers := make(map[*ast.Object]*wrapper)
	for _, stmt := range body.List {
		switch x := stmt.(type) {
		case *ast.AssignStmt:
			if decodedRune(x, env) {
				continue
			}
			if len(x.Lhs) != 1 || len(x.Rhs) != 1 {
				return out, false
			}
			id, ok := x.Lhs[0].(*ast.Ident)
			if !ok || id.Obj == nil || (x.Tok != token.DEFINE && (x.Tok != token.ASSIGN || !local[id.Obj])) {
				return out, false
			}
			if fn, ok := x.Rhs[0].(*ast.FuncLit); ok && x.Tok == token.DEFINE {
				w := directWrapper(body, id, fn)
				if w == nil {
					return out, false
				}
				wrappers[id.Obj] = w
				continue
			}
			local[id.Obj] = true
			delete(slices, id.Obj)
			if v, ok := env.text(x.Rhs[0]); ok {
				env[id.Obj] = fixtureValue{text: v}
			} else {
				delete(env, id.Obj)
				if list, ok := stringSlice(x.Rhs[0]); ok {
					slices[id.Obj] = list
				} else if cssUnsupported(x.Rhs[0]) == "" && jsxLiteral(x.Rhs[0]) == nil {
					return out, false
				}
			}
		case *ast.DeclStmt:
			d, ok := x.Decl.(*ast.GenDecl)
			if !ok || d.Tok != token.VAR && d.Tok != token.CONST {
				return out, false
			}
			for _, spec := range d.Specs {
				v, ok := spec.(*ast.ValueSpec)
				if !ok || len(v.Names) != 1 || len(v.Values) > 1 {
					return out, false
				}
				if v.Type != nil {
					t, ok := v.Type.(*ast.Ident)
					if !ok || t.Name != "string" || t.Obj != nil {
						return out, false
					}
				}
				key := v.Names[0].Obj
				local[key] = true
				if len(v.Values) == 1 {
					if val, ok := env.text(v.Values[0]); ok {
						env[key] = fixtureValue{text: val}
					} else {
						return out, false
					}
				} else if d.Tok == token.VAR {
					env[key] = fixtureValue{}
				} else {
					return out, false
				}
			}
		case *ast.ExprStmt:
			call, ok := x.X.(*ast.CallExpr)
			if !ok {
				return out, false
			}
			fn, ok := call.Fun.(*ast.Ident)
			if ok && wrappers[fn.Obj] != nil {
				if !wrappers[fn.Obj].invoke(env, call) {
					return out, false
				}
				continue
			}
			if !ok || !strings.HasPrefix(fn.Name, "expect") || fn.Obj != nil && fn.Obj.Kind != ast.Fun {
				return out, false
			}
			copyCall := *call
			copyCall.Args = append([]ast.Expr(nil), call.Args...)
			for i, arg := range call.Args {
				if _, plain := literal(arg); plain {
					continue
				}
				if s, ok := env.text(arg); ok {
					copyCall.Args[i] = &ast.BasicLit{Kind: token.STRING, Value: strconv.Quote(s)}
				} else {
					safe := true
					ast.Inspect(arg, func(n ast.Node) bool {
						switch e := n.(type) {
						case *ast.CallExpr, *ast.UnaryExpr, *ast.FuncLit:
							safe = false
						case *ast.Ident:
							if slices[e.Obj] != nil {
								safe = false
							}
						}
						return safe
					})
					if !safe {
						return out, false
					}
				}
			}
			out[call] = []*ast.CallExpr{&copyCall}
		case *ast.IfStmt:
			// Conditional substitutions in table fixtures. Only permit
			// plain assignments to existing, local string bindings.
			test, ok := x.Cond.(*ast.BinaryExpr)
			if !ok || test.Op != token.EQL || x.Init != nil || x.Else != nil {
				return out, false
			}
			l, a := env.text(test.X)
			r, b := env.text(test.Y)
			if !a || !b {
				return out, false
			}
			if l != r {
				continue
			}
			for _, stmt := range x.Body.List {
				set, ok := stmt.(*ast.AssignStmt)
				if !ok || set.Tok != token.ASSIGN || len(set.Lhs) != 1 || len(set.Rhs) != 1 {
					return out, false
				}
				id, ok := set.Lhs[0].(*ast.Ident)
				if !ok || id.Obj == nil || !local[id.Obj] {
					return out, false
				}
				if _, ok := env[id.Obj]; !ok {
					return out, false
				}
				value, ok := env.text(set.Rhs[0])
				if !ok {
					return out, false
				}
				env[id.Obj] = fixtureValue{text: value}
			}
		case *ast.ForStmt:
			if inLoop {
				return out, false
			}
			call, variants := integerTable(x)
			if call == nil || len(variants) == 0 {
				return out, false
			}
			out[call] = variants
		case *ast.RangeStmt:
			key, named := x.Key.(*ast.Ident)
			id, ok := x.Value.(*ast.Ident)
			if inLoop || x.Tok != token.DEFINE || !named || (key.Name != "_" && key.Obj == nil) || !ok || id.Obj == nil {
				return out, false
			}
			list, _ := stringSlice(x.X)
			if src, ok := x.X.(*ast.Ident); ok {
				list = slices[src.Obj]
			}
			if len(list) == 0 {
				return out, false
			}
			expanded := make(map[*ast.CallExpr][]*ast.CallExpr)
			remaining := 4 << 20
			for index, value := range list {
				inner := bindings{id.Obj: {text: value}}
				if key.Name != "_" {
					inner[key.Obj] = fixtureValue{isIndex: true, index: index}
				}
				for k, v := range env {
					inner[k] = v
				}
				calls, ok := fixtures(x.Body, inner, true)
				if !ok {
					return out, false
				}
				for call, variants := range calls {
					// A local helper can contribute several assertions per
					// iteration. Cap the product, not just each dimension.
					if len(expanded[call])+len(variants) > 256 {
						return out, false
					}
					for _, variant := range variants {
						for _, arg := range variant.Args {
							if text, ok := arg.(*ast.BasicLit); ok {
								remaining -= len(text.Value)
								if remaining < 0 {
									return out, false
								}
							}
						}
					}
					expanded[call] = append(expanded[call], variants...)
				}
			}
			for call, variants := range expanded {
				out[call] = variants
			}
		default:
			return out, false
		}
	}
	for _, w := range wrappers {
		out[w.assertion] = w.expanded
	}
	return out, true
}

// The Go parser leaves package selectors unresolved. Don't interpret
// calls through a local import alias as standard fixture operations.
func fixtureImports(file *ast.File) bool {
	known := map[string]string{"fmt": "fmt", "strings": "strings", "testing": "testing",
		"helpers": "github.com/evanw/esbuild/internal/helpers"}
	for _, imp := range file.Imports {
		path, err := strconv.Unquote(imp.Path.Value)
		if err != nil {
			return false
		}
		name := filepath.Base(path)
		if imp.Name != nil {
			name = imp.Name.Name
		}
		if name == "." || known[name] != "" && known[name] != path {
			return false
		}
	}
	return true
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
		safeImports := fixtureImports(f)
		for _, decl := range f.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if !ok || fn.Recv != nil || !strings.HasPrefix(fn.Name.Name, "Test") {
				continue
			}
			test := name + "/" + fn.Name.Name
			result.Tests = append(result.Tests, test)
			var variants map[*ast.CallExpr][]*ast.CallExpr
			if safeImports {
				variants, _ = fixtures(fn.Body, bindings{}, false)
			}
			direct := make(map[*ast.CallExpr]bool)
			for _, stmt := range fn.Body.List {
				if s, ok := stmt.(*ast.ExprStmt); ok {
					if call, ok := s.X.(*ast.CallExpr); ok {
						direct[call] = true
					}
				}
			}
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
				if ident.Obj != nil && ident.Obj.Kind != ast.Fun {
					result.UnmappedCalls = append(result.UnmappedCalls, id)
					return true
				}
				group := filepath.Base(filepath.Dir(name))
				record := func(call *ast.CallExpr, id string) bool {
					// A parser assertion includes the exact diagnostic log in
					// addition to the emitted CSS. Keep even non-empty logs.
					take := false
					css := ""
					switch group {
					case "js_lexer":
						switch ident.Name {
						case "expectString", "expectLexerErrorString", "expectLexerError", "expectNumber", "expectBigInteger", "expectHashbang", "expectIdentifier":
							take = len(call.Args) == 3
						}
					case "js_parser", "js_printer":
						switch ident.Name {
						case "expectPrintedWithUnsupportedFeatures", "expectPrintedWithUnsupportedFeaturesTS", "expectParseErrorWithUnsupportedFeatures":
							if group == "js_parser" && len(call.Args) == 4 {
								features := jsUnsupported(call.Args[1])
								input, a := literal(call.Args[2])
								expected, b := literal(call.Args[3])
								if len(features) > 0 && a && b {
									result.Checks = append(result.Checks, check{ID: id, Helper: ident.Name, Input: input, Expected: expected, Unsupported: features})
									return true
								}
							}
						case "expectPrintedTarget", "expectPrintedTargetASCII", "expectPrintedTargetMinify", "expectPrintedTargetMangle",
							"expectPrintedMangleTarget", "expectPrintedTargetTS", "expectPrintedTargetExperimentalDecoratorTS", "expectPrintedAssignSemanticsTargetTS", "expectParseErrorTarget", "expectParseErrorTargetASCII", "expectParseErrorTargetTS":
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
						case "expectPrintedJSONWithWarning":
							if group == "js_parser" && len(call.Args) == 4 {
								input, a := literal(call.Args[1])
								log, b := literal(call.Args[2])
								expected, c := literal(call.Args[3])
								if a && b && c {
									result.Checks = append(result.Checks, check{ID: id, Helper: ident.Name, Input: input, Expected: expected, Log: log})
									return true
								}
							}
						case "expectPrintedJSON", "expectParseErrorJSON", "expectPrintedExperimentalDecoratorTS", "expectParseErrorExperimentalDecoratorTS", "expectParseError", "expectParseErrorTS", "expectParseErrorJSX", "expectParseErrorTSX":
							take = group == "js_parser" && len(call.Args) == 3
						case "expectPrintedJSXAutomatic", "expectParseErrorJSXAutomatic":
							if group == "js_parser" && automaticJSX(call) {
								input, a := literal(call.Args[2])
								expected, b := literal(call.Args[3])
								if a && b {
									// Variants copy the call but the immutable option
									// belongs to the original AST node.
									source := n.(*ast.CallExpr)
									config := fixedArgument(fn.Body, source, 1, automaticJSX, len(variants[source]) > 0)
									if options := jsxLiteral(config); options != nil {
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
						case "expectPrinted", "expectPrintedMinify", "expectPrintedTS", "expectPrintedAssignSemanticsTS", "expectPrintedMangleAssignSemanticsTS", "expectPrintedTSX", "expectPrintedASCII", "expectPrintedMinifyASCII":
							take = len(call.Args) == 3
						}
					case "css_printer":
						switch ident.Name {
						case "expectPrinted", "expectPrintedMinify", "expectPrintedASCII", "expectPrintedString":
							take = len(call.Args) == 3
						}
					case "css_parser":
						take = cssLogCall(call)
						switch ident.Name {
						case "expectPrintedWithAllPrefixes":
							take = len(call.Args) == 4
							css = "prefixes"
						case "expectPrintedLower", "expectPrintedLowerMangle", "expectPrintedLowerMinify":
							take = len(call.Args) == 4
							css = "all"
						case "expectPrintedLowerUnsupported":
							if lowerCall(call) {
								css = cssUnsupported(call.Args[1])
								if css == "" {
									css = cssUnsupported(fixedArgument(fn.Body, n.(*ast.CallExpr), 1, lowerCall, false))
								}
								input, a := literal(call.Args[2])
								expected, b := literal(call.Args[3])
								log, c := literal(call.Args[4])
								if a && b && c && css != "" {
									result.Checks = append(result.Checks, check{ID: id, Helper: ident.Name, Input: input, Expected: expected, Log: log, CSS: css})
									return true
								}
							}
						}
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
								log, ok3 = literal(fixedArgument(fn.Body, call, 3, cssLogCall, false))
							}
						}
						if ok && ok2 && ok3 {
							result.Checks = append(result.Checks, check{ID: id, Helper: ident.Name, Input: input, Expected: expected, Log: log, Surrogate: unit, CSS: css})
							return true
						}
					}
					return false
				}
				// Keep existing literal IDs stable. Never publish a partial
				// expansion when one of the values could not be resolved.
				if calls := variants[call]; len(calls) > 0 {
					start := len(result.Checks)
					valid := true
					for i, variant := range calls {
						key := id
						if i > 0 {
							key += ":range-" + strconv.Itoa(i)
						}
						if !record(variant, key) {
							valid = false
							break
						}
					}
					if valid {
						return true
					}
					result.Checks = result.Checks[:start]
				}
				if direct[call] && record(call, id) {
					return true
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
