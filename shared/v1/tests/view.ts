import {account,fixtureSummary} from '../src/testing.js';
const summary=fixtureSummary(account);
const main=document.createElement('main');
const heading=document.createElement('h1');heading.textContent='WarpPact V1 fixture — synthetic data';
main.append(heading);
for(const [label,value] of Object.entries(summary)) {
 const p=document.createElement('p');p.textContent=label+': '+value;main.append(p);
}
document.body.append(main);
