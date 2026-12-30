// Only trusted markup runs in the probe. User-supplied strings remain text.
const escape = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
export function scene({ kind, title, status, total, stableShell }, steps = []) {
  const story = kind === 'story';
  const bar =
    '<header><strong>' +
    (story ? 'Moraine / Field Studies' : 'Hafen / Dispatch') +
    '</strong>' +
    (story
      ? '04 &nbsp; / &nbsp; 12'
      : '<button id="toggle" aria-controls="filters" aria-expanded="false">Filters +</button>') +
    '</header>';
  return `<!DOCTYPE html><html lang="en"><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
 <title>${escape(title)}</title><style>
 *{box-sizing:border-box}body{margin:0;font:16px "Helvetica Neue",Arial,sans-serif;color:#153c36;background:#f3f2e9;--bar:64px;overflow-anchor:none}
 header{position:fixed;top:0;left:0;right:0;background:#123832;color:white;z-index:3;display:flex;align-items:center;justify-content:space-between;height:var(--bar);padding:0 5vw}
 strong{font-size:18px;letter-spacing:-.04em}
 .track{height:200vh}.stage{position:sticky;top:0;height:100vh;display:grid;align-items:center;padding:135px 6vw 30px}
 .caption{position:absolute;top:112px;left:6vw;text-transform:uppercase;font:13px Menlo,monospace;letter-spacing:.12em}
 .spread{display:grid;grid-template-columns:minmax(225px,1fr) minmax(200px,1.25fr);gap:5vw;align-items:center}
 .copy{max-width:540px}.copy p{max-width:31ch;line-height:1.5}
 h1{font:normal clamp(42px,7vw,108px)/.98 Georgia,serif;letter-spacing:-.06em;margin:0;overflow-wrap:anywhere}
 .cover{width:100%;height:49vh;background:#8dbbb5;display:block;border-radius:50% 50% 4px 4px}
 button{background:#daf698;color:#163b37;padding:0 18px;min-height:44px;border:none;border-radius:4px;font:inherit;cursor:pointer}
 .board{padding:98px 5vw 10vh;max-width:1180px;margin:auto}.summary{display:grid;grid-template-columns:44% 52%;gap:4%;align-items:center;padding:24px;background:#e0e8db}
 .title{font-size:clamp(28px,4vw,50px);letter-spacing:-.055em;min-width:160px;font-weight:500}
 .badge{justify-self:start;background:#174d41;color:white;white-space:nowrap;padding:10px 14px;border-radius:6px;line-height:1.5}
 .drawer{position:fixed;z-index:2;right:0;top:12px;background:#ffdda6;max-width:92vw;width:300px;padding:24px;box-shadow:0 15px 40px #10373120}
 .stats{font:14px Menlo,monospace;margin-bottom:16px}.tools{display:flex;justify-content:space-between;align-items:center;margin:26px 0 14px}
 table{width:100%;border-collapse:collapse;text-align:left}td,th{padding:17px 3px;border-bottom:1px solid #cccfc5}td:last-child,th:last-child{text-align:right}
 ${stableShell ? '.drawer{top:var(--bar)}.summary .badge{justify-self:end}.summary .title{min-width:0}' : ''}
 ${steps.map((s) => s.css).join('\n')}</style>
 ${bar}
 ${
   story
     ? `<main class="track"><div class="stage"><div class="caption">01 &nbsp; The high plateau</div><div class="spread">
 <div class="copy"><h1>${escape(title)}</h1><p>At first light, follow the snow line from the shelter to the eastern ridge.</p></div>
 <svg class="cover" viewBox="0 0 480 420" preserveAspectRatio="xMidYMid slice" aria-label="Sunrise above the ridge" role="img">
 <circle cx="305" cy="145" r="82" fill="#ffbd58"/><path fill="#47756b" d="M0 261L170 98 302 254 420 101 480 212V420H0Z"/>
 <path fill="#f6f1d9" d="M80 184L170 98 248 190 175 153 149 187 134 151Z"/>
 <path fill="#173e38" d="M0 190Q140 391 480 202V420H0Z"/>
 <path fill="#daba79" d="M161 420Q345 371 276 342T369 246Q288 301 314 322T276 420Z"/></svg></div></div></main>
 <script>function paint(){const span=document.documentElement.scrollHeight-innerHeight;
 const offset=matchMedia('(prefers-reduced-motion: reduce)').matches?0:60*Math.sin(Math.PI*scrollY/span)*innerHeight/span;
 document.querySelector('.caption').style.transform='translateY('+(-offset)+'px)'}
 onscroll=onresize=paint;matchMedia('(prefers-reduced-motion: reduce)').onchange=paint;paint()</script>`
     : `<main class="board"><div class="stats">IN TRANSIT &nbsp; / &nbsp; ${escape(total)} units</div>
 <div class="summary"><div class="title">${escape(title)}</div><span class="badge">${escape(status)}</span></div>
 <div class="tools"><strong>Departures</strong><button id="load">Load 50</button></div><table><thead><tr><th>Trip</th><th>Port</th><th>Leaves</th></tr></thead><tbody></tbody></table></main>
 <aside class="drawer" id="filters" hidden><strong>Filter departures</strong><p><label><input type="checkbox"> Today only</label></p></aside>
 <script>const toggle=document.querySelector('#toggle'), panel=document.querySelector('aside'),load=document.querySelector('#load');
 toggle.onclick=()=>{panel.hidden=!panel.hidden;toggle.setAttribute('aria-expanded',String(!panel.hidden))};
 function rows(n){document.querySelector('tbody').innerHTML=Array.from({length:n},(_,i)=>'<tr><td>HF '+(301+i)+'</td><td>'+['Kiel','Dover','Brest'][i%3]+'</td><td>'+(10+i%11)+':30</td></tr>').join('');load.textContent=n===1?'Load 50':'Show one'}
 load.onclick=()=>rows(document.querySelectorAll('tbody tr').length===1?50:1);rows(1)</script>`
 }
 </html>`;
}
