// Only display identifiers from the pinned Go tests and fixed suite names.
// Raw diagnostics can contain machine-local file paths or input text.
export function failureGroups(ids) {
  const files = {
    'internal/fs/fs_mock_test.go':'Virtual paths',
    'pkg/api/api_impl_test.go':'Directory prefixes',
    'internal/js_parser/js_parser_test.go':'JavaScript parser',
    'internal/js_parser/js_parser_lower_test.go':'JavaScript lowering',
    'internal/js_lexer/js_lexer_test.go':'JavaScript lexer',
    'internal/js_printer/js_printer_test.go':'JavaScript printer',
    'internal/js_parser/ts_parser_test.go':'TypeScript parser',
    'internal/js_parser/json_parser_test.go':'JSON parser',
    'internal/css_parser/css_parser_test.go':'CSS parser',
    'internal/css_printer/css_printer_test.go':'CSS printer',
  }
  const suites = {'js-api-tests':'JavaScript API','plugin-tests':'Plugins',
    'end-to-end-tests':'CLI','wasm-tests':'Wasm CLI','bundle-unix':'Unix bundle snapshots'}
  const areas=new Map()
  for(const id of ids) {
    const match=/^((?:internal|pkg)\/\w+\/\w+_test\.go)\/(Test\w+):\d+:\d+(?::[\w-]+)*$/.exec(id)
    const suite=id.split('/',1)[0]
    const area=match?files[match[1]]:Object.hasOwn(suites,suite)?suites[suite]:undefined
    const key=area??'Other'
    if(!areas.has(key)) areas.set(key,{area:key,count:0,tests:new Map()})
    const group=areas.get(key)
    group.count++
    if(match && area) group.tests.set(match[2],(group.tests.get(match[2])??0)+1)
  }
  return [...areas.values()].map(({area,count,tests})=>({area,count,
    tests:[...tests].sort(([a,n],[b,m])=>m-n||a.localeCompare(b))}))
    .sort((a,b)=>b.count-a.count||a.area.localeCompare(b.area))
}
