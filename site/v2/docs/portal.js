// Search is entirely local. No fetch, analytics, financial state or credentials.
const input=document.querySelector('#search'),results=document.querySelector('#results'),status=document.querySelector('#search-status');
const index=globalThis.WARPPACT_DOCS_INDEX??[];
function search(){
 const terms=input.value.toLowerCase().trim().split(/\s+/).filter(Boolean);results.replaceChildren();
 if(!terms.length){status.textContent='Search V2 documentation';return;}
 const matches=index.map(page=>({...page,score:terms.reduce((n,t)=>n+(page.title.toLowerCase().includes(t)?10:0),0)})).filter(p=>terms.every(t=>(p.title+' '+p.text).toLowerCase().includes(t))).sort((a,b)=>b.score-a.score).slice(0,15);
 status.textContent=matches.length?`${matches.length} matching pages`:'No matching pages. Try a product, route or error code.';
 for(const match of matches){const li=document.createElement('li'),a=document.createElement('a'),p=document.createElement('p');a.href=globalThis.WARPPACT_DOCS_ROOT+match.href;a.textContent=match.title;
 const lower=match.text.toLowerCase(),at=lower.indexOf(terms[0]);p.textContent=(at>30?'…':'')+match.text.slice(Math.max(0,at-30),Math.max(0,at-30)+160)+'…';li.append(a,p);results.append(li);}
}
input?.addEventListener('input',search);
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&document.activeElement===input){input.value='';search();}});
for(const button of document.querySelectorAll('.copy'))button.addEventListener('click',async()=>{const code=button.closest('.code-block').querySelector('code');try{await navigator.clipboard.writeText(code.textContent);button.textContent='Copied';}catch{button.textContent='Select code to copy';const range=document.createRange();range.selectNodeContents(code);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);}});
if(matchMedia('(max-width:800px)').matches)document.querySelector('#contents')?.removeAttribute('open');
