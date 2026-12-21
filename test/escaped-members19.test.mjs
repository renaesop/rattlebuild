import {test} from 'node:test'
import assert from 'node:assert/strict'
import {transformSync,buildSync} from '../index.mjs'

test('escaped reserved words are IdentifierNames after member access operators',()=>{
  const source=String.raw`let obj={var:1,if:41,return(){return this.var+this.if}};
    return [obj.\u0076\u0061\u0072,obj?.\u0069f,obj.\u{72}eturn(),(null)?.\u0063lass]`
  for(const minify of [false,true]){
    for(const target of ['esnext','es2015']){
      const {code}=transformSync(source,{target,minify})
      assert.deepEqual(Function(code)(),[1,41,42,undefined])
    }
  }
  assert.equal(transformSync(String.raw`foo.\u0076\u0061\u0072`).code,'foo.var;\n')
  const m={}
  const js=buildSync({files:{'entry.ts':String.raw`const a: any = {default:42}; module.exports=a./* token */\u0064efault`},
    bundle:true,format:'cjs',entryPoints:['entry.ts'],write:false}).outputFiles[0].text
  Function('module',js)(m)
  assert.equal(m.exports,42)
})

test('escaped reserved words remain early errors as bindings or standalone expressions',()=>{
  for(const [src,message,col,len] of [
    [String.raw`var \u0076\u0061\u0072`,String.raw`Expected identifier but found "\\u0076\\u0061\\u0072"`,4,18],
    [String.raw`\u0076\u0061\u0072 foo`,String.raw`Unexpected "\\u0076\\u0061\\u0072"`,0,18],
    [String.raw`let π=0; const \u0069f=2`,String.raw`Expected identifier but found "\\u0069f"`,16,7],
    [String.raw`f(...\u0076ar)`,String.raw`Unexpected "\\u0076ar"`,5,8],
  ])assert.throws(()=>transformSync(src,{sourcefile:'input.js'}),err=>{
    const [item]=err.errors
    assert.deepEqual([item.text,item.location.file,item.location.column,item.location.length],[message,'input.js',col,len])
    return true
  })
})
