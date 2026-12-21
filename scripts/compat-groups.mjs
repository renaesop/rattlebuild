// Only display identifiers from the pinned Go tests and fixed suite names.
// Raw diagnostics can contain machine-local file paths or input text.
export function failureGroups(ids) {
  const files = {
    'js_parser_test.go':'JavaScript parser',
    'js_parser_lower_test.go':'JavaScript lowering',
    'js_lexer_test.go':'JavaScript lexer',
    'js_printer_test.go':'JavaScript printer',
    'ts_parser_test.go':'TypeScript parser',
    'json_parser_test.go':'JSON parser',
    'css_parser_test.go':'CSS parser',
    'css_printer_test.go':'CSS printer',
  }
  const suites = {'js-api-tests':'JavaScript API','plugin-tests':'Plugins',
    'end-to-end-tests':'CLI','wasm-tests':'Wasm CLI'}
  const areas=new Map()
  for(const id of ids) {
    const match=/^internal\/\w+\/(\w+_test\.go)\/(Test\w+):\d+:\d+(?::[\w-]+)*$/.exec(id)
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
