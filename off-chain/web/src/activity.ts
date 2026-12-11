import {verifyReceipt,resourceBytes,type Delivery,type Operation,type Phase,type Receipt} from '@warppact/v1';
import {h,amount,code,field,list,notice} from './ui.js';
import {href} from './routes.js';

export const PHASE_LABEL:Record<Phase,string>={
 requested:'Requested',validated:'Validated',authorized:'Signed, not sent',submitted:'Submitted',
 pending:'Pending confirmation',confirmed:'Confirmed',rejected:'Rejected',failed:'Failed',
 reconciliation_required:'Needs reconciliation',
};
export const DELIVERY_LABEL:Record<Delivery,string>={
 none:'No resource delivery',waiting:'Waiting for delivery',delivered:'Delivered',disputed:'Delivered, payment disputed',
};
const PHASE_TONE:Partial<Record<Phase,string>>={confirmed:'ok',rejected:'error',failed:'error',reconciliation_required:'warn',pending:'warn',submitted:'warn',authorized:'warn'};

export function operationItem(op:Operation):HTMLLIElement {
 const receiptLink=op.txId===null?null:h('a',{href:href({name:'activity',id:op.accountId,op:op.opId}),'data-link':true},'View receipt');
 return h('li',{class:'card','data-op':op.opId},
  h('h3',null,'Operation ',code(op.opId)),
  list(
   field('Payment',h('span',{class:`badge ${PHASE_TONE[op.phase]??''}`.trim()},PHASE_LABEL[op.phase])),
   field('Delivery',DELIVERY_LABEL[op.delivery]),
   field('Transaction',op.txId===null?'Not established':code(op.txId)),
   field('Updated',op.updatedAt.replace('T',' ').replace(/(\.\d+)?Z$/,' UTC')),
   op.error?field('Error',`${op.error.code}: ${op.error.message}`):null,
  ),
  receiptLink?h('p',null,receiptLink):null);
}

function resourcePreview(receipt:Receipt):HTMLElement|null {
 if(receipt.resource===null)return null;
 const bytes=resourceBytes(receipt.resource);
 const body=h('div',null,h('p',null,`${receipt.resource.mediaType}, ${bytes.length} bytes, SHA-256 matches the receipt.`));
 if(/^(application\/json|text\/)/.test(receipt.resource.mediaType))body.append(h('pre',{class:'resource'},new TextDecoder().decode(bytes)));
 return body;
}

export async function receiptView(input:Receipt):Promise<HTMLElement> {
 const receipt=await verifyReceipt(input);
 const section=h('section',{'aria-labelledby':'wp-receipt',class:'receipt'});
 section.append(h('h2',{id:'wp-receipt',tabindex:'-1'},'Receipt'));
 if(receipt.delivery==='disputed')section.append(notice('warn','Payment disputed','The payment was rolled back after the resource was delivered. Delivery history is kept while the operation is reconciled.'));
 section.append(list(
  field('Amount paid',amount(receipt.amount),'wp-receipt-amount'),
  field('Paid to',code(receipt.payTo)),
  field('Network',receipt.network),
  field('Transaction',code(receipt.txId)),
  field('Output index',receipt.outputIndex),
  field('Spent account state',code(receipt.stateRef)),
  field('Chain point',h('span',null,`slot ${receipt.point.slot}, block `,code(receipt.point.blockHash))),
  field('Depth',`${receipt.depth} blocks`),
  field('Delivery',DELIVERY_LABEL[receipt.delivery],'wp-receipt-delivery'),
  field('Resource',receipt.resourceId??'None (direct payment)'),
  field('Resource hash',receipt.resourceHash?code(receipt.resourceHash):'None'),
 ));
 const preview=resourcePreview(receipt);
 if(preview)section.append(h('h3',null,'Delivered resource'),preview);
 return section;
}
