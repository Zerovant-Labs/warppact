// Infer JSON response shapes from actual TypeScript return types. No runtime imports.
import ts from 'typescript';
export function createTypeSchemas(files,schemas){
 const program=ts.createProgram(files,{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.NodeNext,moduleResolution:ts.ModuleResolutionKind.NodeNext,strict:true,skipLibCheck:true,allowImportingTsExtensions:true,noEmit:true});
 const checker=program.getTypeChecker(),refs=new Map();
 function convert(type,depth=0){
  if(!type||depth>12)return {description:'See source for nested runtime type.'};
  if(type.flags&(ts.TypeFlags.Any|ts.TypeFlags.Unknown))return {};
  if(type.flags&ts.TypeFlags.StringLiteral)return {const:type.value};
  if(type.flags&ts.TypeFlags.NumberLiteral)return {const:type.value};
  if(type.flags&ts.TypeFlags.BooleanLiteral)return {const:type.intrinsicName==='true'};
  if(type.flags&ts.TypeFlags.String)return {type:'string'};
  if(type.flags&ts.TypeFlags.Number)return {type:'number'};
  if(type.flags&ts.TypeFlags.Boolean)return {type:'boolean'};
  if(type.flags&ts.TypeFlags.BigIntLike)return {type:'string',pattern:'^-?[0-9]+$',description:'Bigint serialized as decimal string by applicable HTTP handler.'};
  if(type.flags&ts.TypeFlags.Null)return {type:'null'};
  if(type.isUnion())return {anyOf:type.types.filter(t=>!(t.flags&ts.TypeFlags.Undefined)).map(t=>convert(t,depth+1))};
  if(checker.isArrayType(type)||checker.isTupleType(type)||type.symbol?.name==='ReadonlyArray'){
   const args=checker.getTypeArguments(type);return {type:'array',items:args.length?convert(args[0],depth+1):{}};
  }
  if(refs.has(type))return {$ref:'#/components/schemas/'+refs.get(type)};
  const properties=checker.getPropertiesOfType(type).filter(s=>!s.getDeclarations()?.some(d=>ts.isMethodSignature(d)||ts.isMethodDeclaration(d)));
  if(!properties.length){const index=checker.getIndexTypeOfType(type,ts.IndexKind.String);return {type:'object',additionalProperties:index?convert(index,depth+1):true};}
  const name='Type_'+String(refs.size+1)+'_'+(type.aliasSymbol?.name??type.symbol?.name??'Object').replace(/\W/g,'');refs.set(type,name);schemas[name]={};
  schemas[name]={type:'object',properties:Object.fromEntries(properties.map(s=>[s.name,convert(checker.getTypeOfSymbolAtLocation(s,s.valueDeclaration??s.declarations?.[0]),depth+1)])),required:properties.filter(s=>!(s.flags&ts.SymbolFlags.Optional)).map(s=>s.name),additionalProperties:false};
  return {$ref:'#/components/schemas/'+name};
 }
 return function infer(file,name){const tree=program.getSourceFile(file);let found;
  function walk(n){if(ts.isFunctionDeclaration(n)&&n.name?.text===name){const signature=checker.getSignatureFromDeclaration(n);let result=checker.getReturnTypeOfSignature(signature);result=checker.getAwaitedType(result)??result;found=convert(result);}ts.forEachChild(n,walk);}walk(tree);if(!found)throw Error('Missing source response function '+file+' '+name);return {...found,'x-source':file,'x-return-type-of':name};
 };
}
