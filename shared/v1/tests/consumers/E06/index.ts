import type {GatewayPort,OwnerPort,OwnerBuildRequest,OwnerBuildResult} from '../../../src/index.js';
export async function consume(client:GatewayPort,owner:OwnerPort,request:OwnerBuildRequest):Promise<OwnerBuildResult> {
 if(request.descriptor)await client.getAccount(request.descriptor.accountId);return owner.build(request);
}
