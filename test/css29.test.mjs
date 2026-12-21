import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transform,transformSync} from '../index.mjs'

const css=(source,options)=>transformSync(source,{loader:'css',...options})

test('standalone CSS returns an empty source map without requesting a map',async()=>{
  assert.deepEqual(css('a{b:c}'),{warnings:[],code:'a {\n  b: c;\n}\n',map:'',mangleCache:undefined,legalComments:undefined})
  const result=await transform('a{b:c}',{loader:'css'})
  assert.equal(result.code,'a {\n  b: c;\n}\n')
  assert.equal(result.map,'')
  assert.equal(Object.prototype.propertyIsEnumerable.call(result,'map'),true)
})

test('inline-style follows the platform unless explicitly overridden',()=>{
  const text='a{content:"</STYLE>"}'
  const safe='a {\n  content: "<\\/STYLE>";\n}\n'
  const plain='a {\n  content: "</STYLE>";\n}\n'
  for(const platform of [undefined,'browser','node','neutral']){
    assert.equal(css(text,{platform}).code,platform==='node'||platform==='neutral'?plain:safe)
    assert.equal(css(text,{platform,supported:{'inline-style':true}}).code,safe)
    assert.equal(css(text,{platform,supported:{'inline-style':false}}).code,plain)
  }
  for(const target of ['esnext','es2020','es6','chrome999','chrome0','node8']){
    assert.equal(css(text,{target}).code,safe)
  }
})

test('CSS escapes closing tags in attribute strings, URLs, and inline comments',()=>{
  const input='/*! </style> */a[title="</style>"]{content:"</Style>";background:url("</style>")}'
  assert.equal(css(input,{minify:true}).code,
    '/*! <\\/style> */a[title="<\\/style>"]{content:"<\\/Style>";background:url(<\\/style>)}\n')
  assert.equal(css(input,{minify:true,supported:{'inline-style':false}}).code,
    '/*! </style> */a[title="</style>"]{content:"</Style>";background:url(</style>)}\n')
  assert.equal(css('a{content:"<\\2f style>"}',{platform:'neutral'}).code,
    'a {\n  content: "</style>";\n}\n')
})

test('legal comments can be kept inline, omitted, moved to EOF or returned separately',async()=>{
  const source='/*! Notice */\ny{}'
  assert.equal(css(source,{legalComments:'none'}).code,'y {\n}\n')
  assert.equal(css(source,{legalComments:'inline'}).code,'/*! Notice */\ny {\n}\n')
  const eof=css(source,{legalComments:'eof'})
  assert.equal(eof.code,'y {\n}\n/*! Notice */\n')
  assert.equal(eof.legalComments,undefined)
  const external=await transform(source,{loader:'css',legalComments:'external'})
  assert.equal(external.code,'y {\n}\n')
  assert.equal(external.legalComments,'/*! Notice */\n')
  assert.equal(css('a{}',{legalComments:'external'}).legalComments,undefined)
  assert.throws(()=>css('',{legalComments:'linked'}),
    e=>e.errors?.[0].text==='Cannot transform with linked legal comments')
  assert.throws(()=>css('',{legalComments:'unknown'}),/legal comments|legalComments/i)
})

test('extraction follows rule boundaries and deduplicates in first-seen order',()=>{
  const input='/*! A */a{/*! B */content:"/*! string */";color:/*! value */red}'+
    '/* @license C */b{mask:url(x/*!inside*/y)}/*! A *//* ordinary *//* @preserve D */'
  const result=css(input,{legalComments:'external',minify:true})
  assert.equal(result.legalComments,'/*! A */\n/*! B */\n/* @license C */\n/* @preserve D */\n')
  assert.equal(result.code,'a{content:"/*! string */";color:red}b{mask:url(x/*!inside*/y)}\n')
  assert.equal(css('/*! only */',{legalComments:'eof'}).code,'/*! only */\n')
  assert.equal(css('/*! only */',{legalComments:'external'}).code,'')
})

test('EOF comments precede the footer, retain CSS targets and escape only embedded output',()=>{
  const input='/*! </style> */a{color:#abcd}'
  const options={target:'chrome8',minify:true,banner:'/* header */',footer:'/* end */'}
  const eof=css(input,{...options,legalComments:'eof'})
  assert.equal(eof.code,'/* header */\na{color:rgba(170,187,204,.867)}\n/*! <\\/style> */\n/* end */\n')
  assert.equal(css(input,{legalComments:'eof',platform:'node'}).code,
    'a {\n  color: #abcd;\n}\n/*! </style> */\n')
  const external=css(input,{...options,legalComments:'external'})
  assert.equal(external.code,'/* header */\na{color:rgba(170,187,204,.867)}\n/* end */\n')
  assert.equal(external.legalComments,'/*! </style> */\n')
})

test('multiline notices normalize indentation and keep diagnostic offsets',()=>{
  const input='a {\r\n    /*! Copyright\r\n     * 2026 */\r\n    colro:red;\r\n}'
  const external=css(input,{legalComments:'external',sourcefile:'theme.css'})
  assert.equal(external.legalComments,'/*! Copyright\n * 2026 */\n')
  assert.equal(external.code,'a {\n  colro: red;\n}\n')
  assert.deepEqual(external.warnings.map(w=>[w.location.file,w.location.line,w.location.column]),
    [['theme.css',4,4]])
  assert.equal(css(input,{legalComments:'inline'}).code,'a {\n  /*! Copyright\n   * 2026 */\n  colro: red;\n}\n')
})

test('external notices are isolated from CSS error recovery and from later transforms',async()=>{
  assert.throws(()=>css('/*! Copyright */a{colro:red}',{
    legalComments:'external',logOverride:{'unsupported-css-property':'error'},
  }),error=>error.partialCode==='a {\n  colro: red;\n}\n' && error.errors?.[0].location.column===18)
  await assert.rejects(transform('',{legalComments:'linked'}),
    e=>e.errors?.[0].text==='Cannot transform with linked legal comments')
  const [one,two]=await Promise.all([
    transform('/*! one */ .x{color:red}',{loader:'local-css',legalComments:'external'}),
    transform('/*! two */ .x{color:red}',{loader:'global-css',legalComments:'external'}),
  ])
  assert.equal(one.legalComments,'/*! one */\n')
  assert.equal(one.code,'.stdin_x {\n  color: red;\n}\n')
  assert.equal(two.legalComments,'/*! two */\n')
  assert.equal(two.code,'.x {\n  color: red;\n}\n')
})

test('opaque blocks and preserved input cannot leak comment framing into CSS',()=>{
  const input='/*! A */a{--text: {/*! data */a:b}; color:red;/*! end */}'
  const result=css(input,{legalComments:'external',preserveFormatting:true})
  assert.equal(result.code,'a{--text: {/*! data */a:b}; color:red;}')
  assert.equal(result.legalComments,'/*! A */\n/*! end */\n')
  assert.equal(css('a{color:red;/*! end */}',{legalComments:'none',minify:true}).code,'a{color:red}\n')
})

test('raw recovery tokens and opaque comments retain inline closing-tag protection',()=>{
  const broken=css('a{content:"</style>}')
  assert.equal(broken.code,'a {\n  content: "<\\/style>}\n  ;\n}\n')
  assert.deepEqual(broken.warnings.map(w=>[w.text,w.location.column]),[
    ['Expected "}" to go with "{"',20],['Unterminated string token',20],
  ])
  const url=css('a{background:url(</style> bad)}')
  assert.equal(url.code,'a {\n  background: url(<\\/style> bad);\n}\n')
  assert.equal(url.warnings[0].location.column,26)
  const input='a{--block:{/*! </style> */ x:y}}'
  assert.equal(css(input,{legalComments:'external'}).code,'a {\n  --block:{/*! <\\/style> */ x:y};\n}\n')
  assert.equal(css(input,{platform:'node'}).code,'a {\n  --block:{/*! </style> */ x:y};\n}\n')
})
