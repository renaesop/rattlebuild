const palettes = {
  alpine: ['#7dcacb','#ffedb8','#fff6d7','#739b9a','#48777a','#305b5d','#316e61','#104744','#49b5a2','#126b70','#072f32'],
  sunset: ['#ec8c74','#ffe5a5','#fff4cb','#d28168','#b16363','#794459','#864e5c','#542f48','#e99976','#a84660','#2d2034'],
  dusk: ['#45477f','#eaacb8','#fff4e6','#786e9e','#5c5788','#3f4378','#575784','#30365c','#887fac','#3c477c','#1d2446'],
}

function pine(x, y, size, fill) {
  return <path key={x} transform={'translate('+x+' '+y+') scale('+size+')'} fill={fill}
    d="M-2 0V-10L-20 -7 -11 -21 -17 -19 -9 -34 -14 -32 -7 -45 -11 -44 -5 -58 -8 -57 0 -85 8 -57 5 -58 11 -44 7 -45 14 -32 9 -34 17 -19 11 -21 20 -7 2 -10V0Z" />
}

export default function Landscape({theme}) {
  const [sky, light, sun, far, rock, dark, hill, trees, water, deep, front] = palettes[theme]
  return <svg className="landscape" viewBox="0 0 480 300" role="img" aria-label="Mountain lake at golden hour">
    <defs>
      <linearGradient id="sky" x2="0" y2="1">
        <stop stopColor={sky}/><stop offset="1" stopColor={light}/>
      </linearGradient>
      <linearGradient id="water" x2=".18" y2="1">
        <stop stopColor={water}/><stop offset="1" stopColor={deep}/>
      </linearGradient>
    </defs>
    <path fill="url(#sky)" d="M0 0H480V194H0Z"/>
    <circle cx="307" cy="86" r="45" fill={sun} />
    <path fill={sun} opacity=".64" d="M0 54h68l14 3h45l12 4H0ZM212 90h44l15 3h47l9 3H195ZM339 64h43l8-4h56l15 5h19v4H329Z"/>
    <path fill={far} d="M0 136L88 99 112 111 147 90 205 135 258 104 292 125 323 108 345 119 409 71 480 87V210H0Z"/>
    <path fill={rock} d="M0 99L75 123 132 74 146 76 194 25 221 65 232 71 246 97 260 96 309 143 370 84 390 99 430 64 480 96V189H0Z"/>
    <path fill={dark} d="M194 25L178 93 199 77 159 149 101 174 144 100 119 119 145 75ZM370 84L355 129 379 112 358 170 313 174ZM430 64L420 116 400 120 372 151Z"/>
    <path fill={sun} d="M194 25L221 65 232 71 246 97 220 76 228 94 199 59 207 79 190 52 179 89 174 73 148 92 153 72ZM132 74L145 76 140 88 132 83 104 99ZM260 96L284 119 263 108 247 113ZM370 84L390 99 385 102 368 96 350 110ZM430 64L451 78 432 74 419 87 420 79 386 103Z"/>
    <path fill={hill} d="M0 87Q123 118 175 145L261 180 350 150 480 99V200H0Z"/>
    <path fill={trees} d="M0 116Q91 127 165 166L252 196 335 178 480 131V215H0Z"/>
    {Array.from({length:80}, (_,i) => pine(i*6,201-Math.pow(Math.abs(i-43)/43,1.5)*62,.1+(i*7%11)/40,trees))}
    <path fill="url(#water)" d="M0 188H480V300H0Z"/>
    <path opacity=".28" fill={light} d="M175 188L272 226 373 188ZM0 198L133 242 241 217 125 212Z"/>
    <path opacity=".48" fill={trees} d="M0 190L215 204 32 227 130 237 0 257ZM480 192L328 213 435 226 362 238 480 236Z"/>
    <path fill={sun} opacity=".65" d="M223 194h96v2h-96zm44 12h42v2h-42zm15 7h57v2h-57zm-108 12h76v2h-76zm40 14h78v2h-78zm92 12h42v2h-42zm-152 23h52v2h-52zm-59-42h57v2H95Z"/>
    <path fill={front} d="M0 148L74 183 131 199 175 202 177 206H0ZM480 147L418 179 338 196H480ZM0 242L110 289 165 300H0ZM480 223L416 270 310 300H480Z"/>
    {Array.from({length:16},(_,i)=>pine(i*10,166+i*3,1.2-i*.065+(i%3)*.1,front))}
    {Array.from({length:13},(_,i)=>pine(480-i*10,162+3*i,1.1-i*.075+(i%4)*.08,front))}
    {[[12,276,2],[59,294,1.6],[96,311,1],[461,261,1.7],[417,294,1.4],[375,312,.85]].map(t=>pine(...t,front))}
    <path stroke={dark} strokeWidth="2" fill="none" d="M80 44q8 0 11 6 4-6 11-6m-41-8q6 0 8 4 3-4 9-4m32 18q6 0 8 4 3-4 9-4"/>
  </svg>
}
