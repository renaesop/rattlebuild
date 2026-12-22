import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSync} from '../index.mjs'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

function build(files,options={}) {
  return buildSync({files,entryPoints:['entry.js'],bundle:true,format:'esm',outdir:'/out',write:false,...options})
}

test('bundle notices are collected from JS trivia before pruning and before the footer',()=>{
  const files={'entry.js':'//! top\nimport "./dep"\nconsole.log("/*! literal */")',
    'dep.js':'/*! π */\nconst unused = 1\n//! top\nconsole.log(1)'}
  const [{text}]=build(files,{footer:{js:'// end'}}).outputFiles
  assert.ok(text.endsWith('console.log("/*! literal */");\n/*! π */\n//! top\n// end\n'),text)
  assert.equal(text.indexOf('//! top'),text.lastIndexOf('//! top'))
  const clean=build(files,{legalComments:'none'}).outputFiles[0].text
  assert.doesNotMatch(clean,/π|top/)
  assert.match(clean,/console\.log\("\/\*! literal \*\/"\)/)
})

test('linked comments use sibling names and distinct JS and CSS files with byte metadata',()=>{
  const result=build({'entry.js':'//! π\nimport "./style.css"; run()', 'style.css':'/*! style */x{color:red}'},
    {legalComments:'linked',metafile:true,entryNames:'nested/[name]'})
  const output=Object.fromEntries(result.outputFiles.map(f=>[f.path,f.text]))
  assert.equal(output['/out/nested/entry.js.LEGAL.txt'],'//! π\n')
  assert.equal(output['/out/nested/entry.css.LEGAL.txt'],'/*! style */\n')
  assert.ok(output['/out/nested/entry.js'].endsWith('/*! For license information please see entry.js.LEGAL.txt */\n'))
  assert.ok(output['/out/nested/entry.css'].endsWith('/*! For license information please see entry.css.LEGAL.txt */\n'))
  assert.deepEqual(result.metafile.outputs['out/nested/entry.js.LEGAL.txt'],{imports:[],exports:[],inputs:{},bytes:7})
  assert.deepEqual(result.metafile.outputs['out/nested/entry.css.LEGAL.txt'],{imports:[],exports:[],inputs:{},bytes:13})
})

test('external licenses preserve HTML tags, embedded ones protect the enclosing element',()=>{
  const files={'entry.js':'//! </sCrIpT>\nconsole.log(1)','entry.css':'/*! </style> */x{color:blue}'}
  const options={entryPoints:['entry.js','entry.css']}
  const output=mode=>Object.fromEntries(build(files,{...options,legalComments:mode}).outputFiles.map(f=>[f.path,f.text]))
  const eof=output('eof'),external=output('external')
  assert.ok(eof['/out/entry.js'].endsWith('//! <\\/sCrIpT>\n'))
  assert.ok(eof['/out/entry.css'].endsWith('/*! <\\/style> */\n'))
  assert.equal(external['/out/entry.js.LEGAL.txt'],'//! </sCrIpT>\n')
  assert.equal(external['/out/entry.css.LEGAL.txt'],'/*! </style> */\n')
  assert.doesNotMatch(external['/out/entry.js'],/script|LEGAL/i)
  assert.equal(build({'entry.js':'run()'},{legalComments:'linked'}).outputFiles.length,1)
})

test('group identical package notices, including license-only modules, without closing an enclosing block',()=>{
  const files={'entry.js':'import "pkg/a";import "pkg/b"',
    'node_modules/pkg/a.js':'//! rights */ more',
    'node_modules/pkg/b.js':'//! rights */ more'}
  const text=build(files,{legalComments:'eof'}).outputFiles[0].text
  assert.match(text,/pkg\/a\.js:\npkg\/b\.js:\n/)
  assert.equal(text.indexOf('*/'),text.length-3)
  Function(text)()
  const external=build(files,{legalComments:'external'}).outputFiles
  assert.equal(external.find(f=>f.path.endsWith('.txt')).text,
    'Bundled license information:\n\npkg/a.js:\npkg/b.js:\n  //! rights */ more\n')
})

test('CLI writes an adjacent license file and rejects unsupported modes and missing paths',()=>{
  const cwd=mkdtempSync(join(tmpdir(),'notice-'))
  try {
    const cli=fileURLToPath(new URL('../bin/rattlebuild.mjs',import.meta.url))
    const run=(...args)=>spawnSync(process.execPath,[cli,'entry.js',...args],{cwd,encoding:'utf8'})
    writeFileSync(join(cwd,'entry.js'),'//! copyright\nuse(1)')
    const result=run('--legal-comments=external','--outfile=result.js')
    assert.equal(result.status,0,result.stderr)
    assert.equal(readFileSync(join(cwd,'result.js.LEGAL.txt'),'utf8'),'//! copyright\n')
    assert.equal(readFileSync(join(cwd,'result.js'),'utf8'),'use(1);\n')
    assert.equal(run('--legal-comments=invalid','--outfile=result.js').status,1)
    assert.equal(run('--legal-comments=linked').status,1)
    assert.equal(readFileSync(join(cwd,'result.js'),'utf8'),'use(1);\n')
  } finally {rmSync(cwd,{recursive:true,force:true})}
})

test('hashed paths reflect notices and ignore stripped notices',()=>{
  const path=(notice,legalComments,bundle)=>build({'entry.js':'//! '+notice+'\nrun()'},
    {entryNames:'[name]-[hash]',legalComments,bundle}).outputFiles.find(f=>f.path.endsWith('.js')).path
  for(const bundle of [true,false]) {
    for(const mode of ['eof','linked','external'])
      assert.notEqual(path('a',mode,bundle),path('b',mode,bundle))
    assert.equal(path('a','none',bundle),path('b','none',bundle))
  }
})

test('a shared chunk owns its licenses, other entries keep their own notices',()=>{
  const files={'entry.js':'//! entry\nimport "./shared";run(1)','other.js':'//! other\nimport "./shared";run(2)',
    'shared.js':'/*! shared */run(3)'}
  const result=build(files,{legalComments:'external',entryPoints:['entry.js','other.js'],splitting:true})
  const notices=result.outputFiles.filter(f=>f.path.endsWith('.LEGAL.txt'))
  assert.equal(notices.length,3)
  assert.equal(notices.find(f=>f.path.endsWith('entry.js.LEGAL.txt')).text,'//! entry\n')
  assert.equal(notices.find(f=>f.path.endsWith('other.js.LEGAL.txt')).text,'//! other\n')
  assert.equal(notices.find(f=>f.path.includes('chunk-')).text,'/*! shared */\n')
})

test('a CSS-only entry preserves explicit inline placement and moves default notices to EOF',()=>{
  const files={'entry.css':'/*! legal */a{color:blue}'}
  const options={entryPoints:['entry.css'],minifyWhitespace:true}
  assert.equal(build(files,options).outputFiles[0].text,'a{color:blue}\n/*! legal */\n')
  assert.equal(build(files,{...options,legalComments:'inline'}).outputFiles[0].text,'/*! legal */a{color:blue}')
})

test('notices do not split literals or leak across entry points when mapping JS and CSS',()=>{
  const files={'entry.js':'//! credit\nlog("/*! literal */")','entry.css':'/*! credit */ a{color:red}'}
  const result=build(files,{legalComments:'linked',sourcemap:'linked',entryPoints:['entry.js','entry.css']})
  const read=name=>result.outputFiles.find(f=>f.path==='/out/'+name).text
  assert.equal(read('entry.js.LEGAL.txt'),'//! credit\n')
  assert.equal(read('entry.css.LEGAL.txt'),'/*! credit */\n')
  assert.ok(read('entry.js').endsWith('/*! For license information please see entry.js.LEGAL.txt */\n//# sourceMappingURL=entry.js.map\n'))
  assert.ok(read('entry.css').endsWith('/*! For license information please see entry.css.LEGAL.txt */\n/*# sourceMappingURL=entry.css.map */\n'))
  assert.deepEqual(JSON.parse(read('entry.js.map')).sourcesContent,[files['entry.js']])
  assert.deepEqual(JSON.parse(read('entry.css.map')).sourcesContent,[files['entry.css']])
})

test('stdin notices, line separators, intervening expressions and invalid paths',()=>{
  const stdin={contents:'//! é\u2028const n=/* @license inside expression */ 4;use(n,"//! literal")'}
  const emit=options=>buildSync({bundle:true,write:false,stdin,...options}).outputFiles[0].text
  const code=emit({})
  assert.ok(code.endsWith('//! é\n'),code)
  assert.doesNotMatch(code,/inside expression/)
  let log
  Function('use',code)((...args)=>log=args)
  assert.deepEqual(log,[4,'//! literal'])
  for(const legalComments of ['linked','external'])
    assert.throws(()=>emit({legalComments}),/without an output path/)
  assert.throws(()=>emit({legalComments:'toString'}),/Invalid legalComments/)
})

test('a collision on the license file aborts a CLI build before writing either output',()=>{
  const cwd=mkdtempSync(join(tmpdir(),'legal-'))
  try {
    const cli=fileURLToPath(new URL('../bin/rattlebuild.mjs',import.meta.url))
    writeFileSync(join(cwd,'entry.js'),'//! copyright\nrun()')
    writeFileSync(join(cwd,'out.js'),'original')
    writeFileSync(join(cwd,'out.js.LEGAL.txt'),'unchanged')
    const result=spawnSync(process.execPath,[cli,'entry.js','--legal-comments=linked','--outfile=out.js',
      '--metafile=out.js.LEGAL.txt'],{cwd,encoding:'utf8'})
    assert.equal(result.status,1)
    assert.equal(readFileSync(join(cwd,'out.js'),'utf8'),'original')
    assert.equal(readFileSync(join(cwd,'out.js.LEGAL.txt'),'utf8'),'unchanged')
  } finally {rmSync(cwd,{recursive:true,force:true})}
})
