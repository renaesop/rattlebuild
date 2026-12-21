import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {build,transformSync} from '../index.mjs'

function animationCSS(input,loader='local-css',options={}) {
  return transformSync(input,{loader,sourcefile:'motion.css',minifyWhitespace:true,...options})
}

test('local keyframes and references have one exported name, including forward references',async()=>{
  const source='.box{animation:1s ease spin;animation-name:spin,none,Spin}'+
    '@keyframes spin{from{opacity:0}to{opacity:1}}@keyframes Spin{50%{opacity:.5}}'
  const {outputFiles}=await build({
    files:{'motion.module.css':source,'main.js':'import styles from "./motion.module.css";export default styles'},
    entryPoints:['main.js'],plugins:[],bundle:true,format:'cjs',outfile:'bundle.js',write:false,minifyWhitespace:true,
  })
  const module={exports:{}}
  runInNewContext(outputFiles.find(f=>f.path.endsWith('.js')).text,{module,exports:module.exports})
  assert.deepEqual({...module.exports.default},{box:'motion_box',spin:'motion_spin',Spin:'motion_Spin'})
  assert.equal(outputFiles.find(f=>f.path.endsWith('.css')).text,
    '.motion_box{animation:1s ease motion_spin;animation-name:motion_spin,none,motion_Spin}'+
    '@keyframes motion_spin{from{opacity:0}to{opacity:1}}@keyframes motion_Spin{50%{opacity:.5}}')
})

test('keyword slots take precedence over animation names independently in each shorthand item',()=>{
  const source='a{animation:1s linear linear,2s 3 infinite,reverse reverse,forwards both,running paused,'+
    '1s ease-in-out -20ms infinite alternate-reverse both paused pulse!important}'
  assert.equal(animationCSS(source).code,
    'a{animation:1s linear motion_linear,2s 3 motion_infinite,reverse motion_reverse,forwards motion_both,'+
    'running motion_paused,1s ease-in-out -20ms infinite alternate-reverse both paused motion_pulse!important}\n')
})

test('nested function commas and decimals never split the list or create a class selector',()=>{
  const source='a{animation:.5s steps(4,end) linear,1s cubic-bezier(.1,.2,.3,1) ease,'+
    '2s linear(0,1) wobble,var(--duration,2s) spin;animation-name:var(--name,slide),pop}'
  assert.equal(animationCSS(source).code,
    'a{animation:.5s steps(4,end) motion_linear,1s cubic-bezier(.1,.2,.3,1) motion_ease,'+
    '2s linear(0,1) motion_wobble,var(--duration,2s) motion_spin;animation-name:var(--name,slide),motion_pop}\n')
})

test('quoted names, escaped names and CSS-wide values stay distinct',()=>{
  const source='@keyframes "none"{}@keyframes s\\70 in{}@keyframes "fade out"{}'+
    'div{animation-name:none,"none",spin,"fade out",Inherit,INITIAL,unset,revert,revert-layer;animation:1s "linear"}'
  assert.equal(animationCSS(source).code,
    '@keyframes motion_none{}@keyframes motion_spin{}@keyframes motion_fade\\ out{}'+
    'div{animation-name:none,motion_none,motion_spin,motion_fade\\ out,Inherit,INITIAL,unset,revert,revert-layer;animation:1s motion_linear}\n')
})

test('bare scopes on selectors and explicit scopes on keyframes override the loader',()=>{
  const source='@keyframes :global(shared){}@keyframes :local(private){}'+
    'div :global{animation-name:shared,"none"}div :local{animation-name:private,"none"}'+
    'span{animation:1s :global(shared),2s :local(private)}'
  for(const loader of ['local-css','global-css']) {
    assert.equal(animationCSS(source,loader).code,
      '@keyframes shared{}@keyframes motion_private{}div{animation-name:shared,"none"}'+
      'div{animation-name:motion_private,motion_none}span{animation:1s shared,2s motion_private}\n')
  }
})

test('nested and prefixed animation declarations share scope without touching unrelated properties',()=>{
  const source='@media screen{@-webkit-keyframes reveal{to{opacity:1}}.card{'+
    '-webkit-animation:reveal 1s;animation-delay:1s;animation-timing-function:linear;'+
    '--animation:reveal;content:"animation:reveal";&:hover{animation-name:reveal}}}'
  assert.equal(animationCSS(source).code,
    '@media screen{@-webkit-keyframes motion_reveal{to{opacity:1}}.motion_card{'+
    '-webkit-animation:motion_reveal 1s;animation-delay:1s;animation-timing-function:linear;'+
    '--animation:reveal;content:"animation:reveal";&:hover{animation-name:motion_reveal}}}\n')
  assert.equal(animationCSS(source,'global-css').code,source+'\n')
  assert.equal(animationCSS(source,'css').code,source+'\n')
})

test('invalid explicit scopes fail instead of capturing an adjacent animation',()=>{
  assert.throws(()=>animationCSS('@keyframes :local(){}'),/animation name/)
  assert.throws(()=>animationCSS('a{animation-name::global(a,b)}'),/animation name/)
  assert.throws(()=>animationCSS('a{animation:1s :local(unknown }'),SyntaxError)
})

test('time dimensions, iteration numbers and nested timing functions fill distinct slots',()=>{
  const input='a{animation:1e3ms pop,+.5s blink,2s 1e+2 infinite,1s auto spin,1s steps(2,jump-start) step-start}'
  assert.equal(animationCSS(input).code,
    'a{animation:1e3ms motion_pop,+.5s motion_blink,2s 1e+2 motion_infinite,1s auto motion_spin,1s steps(2,jump-start) motion_step-start}\n')
})

test('removing a scope cannot join a duration or at-keyword to a name',()=>{
  const source='@keyframes:local(fade){}a{animation:1s:local(fade),2s :global(linear),3s :global(step-start)}'
  assert.equal(animationCSS(source).code,'@keyframes motion_fade{}a{animation:1s motion_fade,2s "linear",3s "step-start"}\n')
})

test('module scopes honor escaped and case-insensitive property names while names keep their case',()=>{
  const source='@KEYFRAMES B\\6f unce{}a{ANIM\\41 TION-NAME:Bounce,bounce;Animation:1s EASE Bounce}'
  assert.equal(animationCSS(source).code,
    '@KEYFRAMES motion_Bounce{}a{ANIMATION-NAME:motion_Bounce,motion_bounce;Animation:1s EASE motion_Bounce}\n')
})

test('a reserved animation keyword is a name only when quoted',()=>{
  const invalid=animationCSS('@keyframes \\6e one{}a{animation-name:none,default,revert-layer}')
  assert.equal(invalid.code,'@keyframes none{}a{animation-name:none,default,revert-layer}\n')
  assert.deepEqual(invalid.warnings.map(w=>[w.text,w.location.column,w.location.length]),[
    ['Cannot use "none" as a name for "@keyframes" without quotes',11,7],
  ])
  assert.equal(animationCSS('a{animation:1s "step-start",1s "auto";animation-name:"default"}','css').code,
    'a{animation:1s "step-start",1s "auto";animation-name:"default"}\n')
})

test('explicit global animations do not collide with prefixed local definitions or references',()=>{
  const source='@keyframes spin{}@keyframes :global(motion_spin){}'+
    'a{animation-name:spin,:global(motion_spin);--raw:spin;animation:var(--raw,spin)}'
  assert.equal(animationCSS(source).code,
    '@keyframes motion__spin{}@keyframes motion_spin{}'+
    'a{animation-name:motion__spin,motion_spin;--raw:spin;animation:var(--raw,spin)}\n')
})
