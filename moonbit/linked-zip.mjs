// The offline editor has no network or npm runtime. ZIP32, method 0
// (store) keeps artifacts byte-identical and works in standard unzip tools.
const utf8 = new TextEncoder()
const crcTable = Uint32Array.from({length:256}, (_, value) => {
  for (let bit=0; bit<8; bit++) value=(value>>>1) ^ ((value&1)?0xedb88320:0)
  return value
})

function crc32(bytes) {
  let value = -1
  for (const octet of bytes) value = crcTable[(value^octet)&255] ^ (value>>>8)
  return ~value >>> 0
}

function record(size, magic) {
  const d=new DataView(new ArrayBuffer(size))
  d.setUint32(0,magic,true)
  return d
}

// Entry order matches the linker. Never use a source path as an archive path.
export function moduleZip(result, demo='') {
  const names=new Set()
  const files=result.files.map(({name,code})=>{
    if(!/^m[0-9]{1,6}\.mjs$/.test(name)||names.has(name)||typeof code!=='string')
      throw Error('Invalid linked output')
    names.add(name)
    return [name,code]
  })
  if(!names.has(result.entry)||!result.entries.length||
     !result.entries.every(name=>names.has(name))) throw Error('Invalid entry point')
  const manifest={...result,files:result.files.map(({code,...info})=>info)}
  files.push(['manifest.json',JSON.stringify(manifest,null,2)+'\n'])
  if(demo) files.push(['demo.mjs',demo])
  if(files.length>=65535)throw Error('Too many files')
  const body=[],directory=[]
  let position=0,indexSize=0
  for(const [name,text] of files){
    const path=utf8.encode(name),bytes=utf8.encode(text)
    const local=record(30,0x04034b50),central=record(46,0x02014b50)
    const checksum=crc32(bytes)
    local.setUint16(4,20,true)
    local.setUint16(6,0x800,true) // UTF-8
    local.setUint16(12,33,true)   // constant 1980-01-01, midnight
    local.setUint32(14,checksum,true)
    local.setUint32(18,bytes.length,true)
    local.setUint32(22,bytes.length,true)
    local.setUint16(26,path.length,true)
    central.setUint16(4,20,true)
    new Uint8Array(central.buffer).set(new Uint8Array(local.buffer,4,26),6)
    central.setUint32(42,position,true)
    body.push(local.buffer,path,bytes)
    directory.push(central.buffer,path)
    position+=30+path.length+bytes.length
    indexSize+=46+path.length
    if(position+indexSize+22>0xffffffff)throw Error('Archive too large')
  }
  const end=record(22,0x06054b50)
  end.setUint16(8,files.length,true)
  end.setUint16(10,files.length,true)
  end.setUint32(12,indexSize,true)
  end.setUint32(16,position,true)
  return new Blob([...body,...directory,end.buffer],{type:'application/zip'})
}

// Only the three unchanged fixtures have a known contract. Never offer to
// execute local projects, edited sources or examples requiring a React host.
export function sampleRunner(key,original,selection,result) {
  if(!['ts','jsx','multi'].includes(key) || result.external.length ||
     (selection.mode && selection.mode!=='automatic') ||
     JSON.stringify(original.files)!==JSON.stringify(selection.files))return ''
  const [first,second]=result.entries
  const specifier=name=>{
    if(!/^m[0-9]{1,6}\.mjs$/.test(name))throw Error('Invalid entry point')
    return JSON.stringify('./'+name)
  }
  switch(key){
    case 'ts': return 'import {due,receipt} from '+specifier(first)+'\n'+
      'console.log(due,(await receipt()).format([12,30]))\n'
    case 'jsx': return 'import {Status} from '+specifier(first)+'\n'+
      'const tree=Status({count:3})\n'+
      'console.log(tree.type,...tree.props.children.map(item=>item.props.children))\n'
    case 'multi': return 'import {viewCard,help} from '+specifier(first)+'\n'+
      'import {amount} from '+specifier(second)+'\n'+
      'console.log(amount,(await (await viewCard()).receipt()).line,(await help()).title)\n'
  }
}
