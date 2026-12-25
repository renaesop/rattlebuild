// Post-stackification code sharing for the wasm32 Rattle ABI. Only append
// functions: no existing type, import, function or table index moves.
const I=0x7f,L=0x7e // Wasm parameter and result types i32 and i64
const TRAP=0, IF=4, END=11, BR_IF=13, CALL=16, VOID=0x40
const GET=0x20, SET=0x21, TEE=0x22, GLOBAL_GET=0x23, GLOBAL_SET=0x24
const STORE64=0x37, I32=0x41, I64=0x42 // i64.store, i32.const, i64.const
const LT_U=0x49, EQZ64=0x50, NE64=0x52, ADD=0x6a, SUB=0x6b
const AND=0x71, SHR_U=0x76, OR64=0x84, SHL64=0x86, EXTEND_U=0xad

// Encode unsigned and signed LEB128 values. Only inspect the low 32 bits
// of immediates with read(). Wide constants use location() or stay intact.
const get=i=>[GET,...u(i)]
const u=n=>n<128?[n]:[128|(n&127),...u(n>>>7)]
const s=n=>n>=-64&&n<64?[n&127]:[128|(n&127),...s(n>>7)]
const num=n=>[I32,...s(n)]
const call=i=>[CALL,...u(i)]
const read=(b,p)=>{
  let n=0,shift=0
  while(b[p]&128) {n|=(b[p++]&127)<<shift;shift+=7}
  return (n|(b[p]<<shift))>>>0
}
function skip(b,i) {
  while(b[i++]&128) {}
  return i
}
// Walk only validated instructions. Don't match inside immediates,
// branch tables, the data segment or a future extension we can't decode.
function scan(b) {
  let pos=skip(b,0)
  for(let n=read(b,0);n--;) {
    pos=skip(b,pos)
    if(b[pos]<0x7c || b[pos]>0x7f) return // Numeric locals only.
    pos++
  }
  const offsets=[],ops=[]
  while(pos<b.length) {
    offsets.push(pos)
    const op=b[pos++]
    ops.push(op)
    if(op===14) { // br_table, including the default label
      const n=read(b,pos)
      pos=skip(b,pos)
      for(let j=0;j<=n;j++) pos=skip(b,pos)
    } else if(op===0xfc) { // Saturating conversions and bulk memory
      const code=read(b,pos)
      pos=skip(b,pos)
      if(code===8||code===10) pos=skip(b,skip(b,pos))
      else if(code===9||code===11) pos=skip(b,pos)
      else if(code>7) return
    } else if(op===17 || op>=40&&op<=62) {
      if(op!==17 && read(b,pos)>3) return // Single wasm32 memory, byte alignment exponent.
      pos=skip(b,skip(b,pos))
    } else if(op>=2&&op<=4||op===12||op===13||op===16||op>=32&&op<=36||op>=63&&op<=66) pos=skip(b,pos)
    else if(op===67) pos+=4
    else if(op===68) pos+=8
    else if(!(op<=1||op===5||op===11||op===15||op===26||op===27||op>=69&&op<=196)) return
  }
  offsets.push(pos)
  return {offsets,ops}
}

function parts(b) {
  const result=[]
  for(let p=8;p<b.length;) {
    const id=b[p++],length=read(b,p)
    p=skip(b,p)
    result.push({id,bytes:b.subarray(p,p+length)})
    p+=length
  }
  return result
}
function functionBodies(bytes) {
  let p=skip(bytes,0)
  const result=[]
  for(let n=read(bytes,0);n--;) {
    const len=read(bytes,p)
    p=skip(bytes,p)
    result.push(bytes.subarray(p,p+len))
    p+=len
  }
  return result
}
function append(section,entries) {
  const bytes=section.bytes
  section.bytes=Buffer.concat([Buffer.from(u(read(bytes,0)+entries.length)),bytes.subarray(skip(bytes,0)),...entries])
}
const lengthPrefix=b=>Buffer.concat([Buffer.from(u(b.length)),b])
const store=(offset,base,val)=>[...base,...val,STORE64,0,...u(offset)]
// A diagnostic location is (line << 32) | column. Pack only values
// that round-trip exactly, using a byte for the smaller field.
function location(b,start,end) {
  // Signed LEB128, limit to nonnegative values below 2^48.
  if(end-start!==8&&end-start!==7||b[end-1]>=64) return
  let n=0
  for(let j=end-1;j>start;j--) n=n*128+(b[j]&127)
  const low=n>>>0, high=Math.floor(n/4294967296)
  if(low<256 && high>0 && high<65536) return high*256+low
}
const unpack=i=>[
  ...get(i),I32,8,SHR_U,EXTEND_U,I64,32,SHL64,
  ...get(i),...num(255),AND,EXTEND_U,OR64,
]

// Wasm's memory offset adds without wrapping. Trap before either store
// if lowering a static offset to i32.add would wrap into low memory.
// Keep the two stores separate so a fault on the second retains the first.
const address=[GET,0,GET,1,ADD,TEE,1,GET,0,LT_U,IF,VOID,TRAP,END]

function rewrite(body,helper,abi) {
  const info=scan(body)
  if(!info) return body
  const {offsets:p,ops:o}=info, chunks=[]
  const val=i=>read(body,p[i]+1)
  const bytes=i=>body.subarray(p[i],p[i+1])
  const small=(i,v)=>p[i+1]===p[i]+2 && body[p[i]+1]===v
  const offset=i=>read(body,p[i]+2)
  const same=(i,j)=>val(i)===val(j)
  let start=0
  for(let i=0;i<o.length;i++) {
    const op=o[i]
    function put(count,code) {
      chunks.push(body.subarray(start,p[i]),Buffer.from(code))
      i+=count-1
      start=p[i+1]
    }

    // Iterator::any specializations branch on ((x != 0) - 1).
    // Only fold a branch condition: the integer result itself can be -1.
    if(op===I64 && small(i,0) && o[i+1]===NE64 && o[i+2]===I32 &&
       small(i+2,1) && o[i+3]===SUB && o[i+4]===BR_IF) {
      put(4,[EQZ64]) // i64.eqz
      continue
    }

    // The stack prologue saves the old and new stack pointers in two
    // locals. The helper returns both, after checking the same guard.
    if(op===GLOBAL_GET && small(i,0) && o[i+1]===TEE && o[i+2]===I32 &&
       (o[i+3]===SUB||o[i+3]===ADD) && o[i+4]===TEE && !same(i+1,i+4) &&
       o[i+5]===I32 && val(i+5)===65536 && o[i+6]===LT_U && o[i+7]===IF && small(i+7,VOID) &&
       o[i+8]===I32 && small(i+8,1) && o[i+9]===CALL && val(i+9)===abi.abort && o[i+10]===TRAP && o[i+11]===END &&
       o[i+12]===GET && same(i+4,i+12) && o[i+13]===GLOBAL_SET && small(i+13,0)) {
      const math=o[i+3]
      const reserve=helper('frame:'+math,[I],[I,I],()=>[
        GLOBAL_GET,0,GLOBAL_GET,0,GET,0,math,TEE,0,...num(65536),LT_U,IF,VOID,I32,1,...call(abi.abort),TRAP,END,
        GET,0,GLOBAL_SET,0,GET,0])
      put(14,[...bytes(i+2),...reserve,SET,...u(val(i+4)),SET,...u(val(i+1))])
      continue
    }

    // Keep the conditional and unreachable in the caller. Only an error
    // takes the extra call, and source coordinates are reconstructed exactly.
    if(op===IF && small(i,VOID) && o[i+1]===I32 && p[i+2]-p[i+1]===2 && val(i+1)<3 &&
       o[i+2]===GET && o[i+3]===I64 && o[i+4]===CALL && val(i+4)===abi.failure &&
       o[i+5]===TRAP && o[i+6]===END) {
      const kind=val(i+1), pos=location(body,p[i+3],p[i+4])
      if(pos!==undefined) {
        const fail=helper('fail:'+kind,[L,I],[],()=>[...num(kind),GET,0,...unpack(1),...call(abi.failure)])
        put(7,[IF,VOID,...bytes(i+2),...num(pos),...fail,TRAP,END])
        continue
      }
    }

    // Match two consecutive writes with exactly the same base local.
    // Only side-effect-free operands may be passed ahead of the first store.
    if((op===GET||op===TEE) && (o[i+1]===GET||o[i+1]===I64) && o[i+2]===STORE64 &&
       o[i+3]===GET && same(i,i+3) && (o[i+4]===I64||o[i+4]===GET) && o[i+5]===STORE64 &&
       body[p[i+2]+1]===0 && body[p[i+5]+1]===0 && offset(i+5)===offset(i+2)+8) {
      const off=offset(i+2)
      const pos=o[i+4]===I64 ? location(body,p[i+4],p[i+5]) : undefined
      if(pos!==undefined && op===GET && o[i+6]===GET && o[i+7]===GET &&
          o[i+8]===GET && same(i,i+8) && o[i+9]===I32 && Buffer.from(num(off)).equals(bytes(i+9)) &&
          o[i+10]===ADD && o[i+11]===CALL && val(i+11)===abi.bounds) {
        const bounds=helper('bounds',[I,I,L,I,L,L],[],()=>[
          ...address,
          ...store(0,get(1),get(2)),...store(8,get(1),unpack(3)),GET,4,GET,5,GET,1,...call(abi.bounds)])
        put(12,[...bytes(i),...num(off),...bytes(i+1),...num(pos),...bytes(i+6),...bytes(i+7),...bounds])
        continue
      }
      if(pos!==undefined || off>0) {
        const usePos=pos!==undefined
        const pair=helper('pair:'+usePos,[I,I,L,usePos?I:L],[],()=>[
          ...address,
          ...store(0,get(1),get(2)),...store(8,get(1),usePos?unpack(3):get(3))])
        put(6,[...bytes(i),...num(off),...bytes(i+1),...(usePos?num(pos):bytes(i+4)),...pair])
        continue
      }
      // Rattle places many static strings just above 8 MiB. A 20-bit
      // displacement and six-bit length fit in one nonnegative i32.
      if(off===0 && o[i+1]===I64 && p[i+2]-p[i+1]===5 && o[i+4]===I64 && p[i+5]-p[i+4]===2 && val(i+4)<64) {
        const addr=val(i+1), len=val(i+4)
        if(addr>=0x800000 && addr<0x900000) {
          const str=helper('str',[I,I],[],()=>[
            ...store(0,get(0),[GET,1,I32,6,SHR_U,...num(0x800000),ADD,EXTEND_U]),
            ...store(8,get(0),[GET,1,I32,63,AND,EXTEND_U])])
          put(6,[...bytes(i),...num((addr-0x800000)*64+len),...str])
          continue
        }
      }
    }
  }
  return chunks.length?Buffer.concat([...chunks,body.subarray(start)]):body
}

// For Binaryen output with the pinned Rattle feature set. This is a final
// codegen step, before writing the release module, never a runtime parser.
export function compact(input,abi) {
  const original=new WebAssembly.Module(input)
  const sections=parts(Buffer.from(input))
  const find=id=>sections.find(s=>s.id===id)
  const types=find(1),funcs=find(3),code=find(10)
  if(!code || !funcs || !types) return input
  const helpers=new Map(), typeIds=new Map(), signatures=[],extra=[]
  const imports=WebAssembly.Module.imports(original).filter(x=>x.kind==='function').length
  const first=read(funcs.bytes,0)+imports
  function helper(key,args,results,emit) {
    if(!helpers.has(key)) {
      const signature=Buffer.from([0x60,args.length,...args,results.length,...results])
      const id=signature.toString('hex')
      if(!typeIds.has(id)) {
        typeIds.set(id,read(types.bytes,0)+signatures.length)
        signatures.push(signature)
      }
      extra.push(Buffer.from(u(typeIds.get(id))))
      helpers.set(key,{call:call(first+helpers.size),body:Buffer.from([0,...emit(),END])})
    }
    return helpers.get(key).call
  }
  // Leave Binaryen's high-frequency, one-byte call targets inline.
  let changed=false
  const bodies=functionBodies(code.bytes).map((body,i)=>{
    if(i+imports<128) return body
    const result=rewrite(body,helper,abi)
    if(result!==body) changed=true
    return result
  })
  if(!changed) return input
  append(types,signatures)
  append(funcs,extra)
  for(const h of helpers.values()) bodies.push(h.body)
  code.bytes=Buffer.concat([Buffer.from(u(bodies.length)),...bodies.map(lengthPrefix)])
  const result=Buffer.concat([input.subarray(0,8),...sections.flatMap(({id,bytes})=>[Buffer.from([id]),lengthPrefix(bytes)])])
  if(!WebAssembly.validate(result)) throw new Error('Invalid shared Wasm code')
  return result
}
