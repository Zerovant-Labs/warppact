export type Route=
 {name:'home'}|{name:'new'}|{name:'connect'}|
 {name:'account';id:string}|{name:'policy';id:string}|{name:'activity';id:string;op:string|null}|
 {name:'notFound';path:string};

const ACCOUNT_ID=/^(preprod|devnet):[0-9a-f]{56}\.5750$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function parseRoute(pathname:string,search=''):Route {
 const path=pathname.replace(/\/+$/,'')||'/';
 if(path==='/')return {name:'home'};
 if(path==='/accounts/new')return {name:'new'};
 if(path==='/connect-agent')return {name:'connect'};
 const match=/^\/accounts\/([^/]+)(?:\/(policy|activity))?$/.exec(path);
 if(match){
  let id:string;
  try{id=decodeURIComponent(match[1]);}catch{return {name:'notFound',path};}
  if(!ACCOUNT_ID.test(id))return {name:'notFound',path};
  if(match[2]==='policy')return {name:'policy',id};
  if(match[2]==='activity'){
   const op=new URLSearchParams(search).get('op');
   return {name:'activity',id,op:op!==null&&UUID.test(op)?op:null};
  }
  return {name:'account',id};
 }
 return {name:'notFound',path};
}

export function href(route:Route):string {
 switch(route.name){
  case 'home':return '/';
  case 'new':return '/accounts/new';
  case 'connect':return '/connect-agent';
  case 'account':return `/accounts/${encodeURIComponent(route.id)}`;
  case 'policy':return `/accounts/${encodeURIComponent(route.id)}/policy`;
  case 'activity':return `/accounts/${encodeURIComponent(route.id)}/activity${route.op?`?op=${route.op}`:''}`;
  case 'notFound':return route.path;
 }
}

export function title(route:Route):string {
 const names:Record<Route['name'],string>={home:'Owner console',new:'Create account',connect:'Connect an agent',account:'Account',policy:'Spending policy',activity:'Activity',notFound:'Page not found'};
 return `${names[route.name]} - WarpPact`;
}
