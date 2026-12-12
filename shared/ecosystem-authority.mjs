import {validateAdministrationModel} from './administration-model.mjs';
import {createPublicKey, verify, createHmac} from 'node:crypto';
import {canonical} from './signed-action.mjs';

export const ECOSYSTEM_ENDPOINT='https://roles.bittrees.org/api/authority/ecosystem-decision';
export const MAX_DECISION_AGE=5000;
// Generated from authority-map.json by scripts/check-authority-map.mjs --write.
// Keep this module self-contained for consumers that vendor the shared files.
export const ecosystemSources={
 "workflow":{"host":"workflow.bittrees.org","scope":"ecosystem.workflow","resource":"project:workflow","adminSurface":true,"roles":["roles-reviewer"]},
 "gov":{"host":"gov.bittrees.org","scope":"ecosystem.gov","resource":"project:gov","adminSurface":true,"roles":["admin","moderator","operations"],"extraActions":["community.roles.manage","community.moderation.manage","rooms.manage","rooms.propose"]},
 "research":{"host":"research.bittrees.org","scope":"ecosystem.research","resource":"project:research","adminSurface":true,"roles":["executive","assistant","researcher","steward"],"extraActions":["research.credentials.define","research.credentials.assign","community.roles.manage","community.moderation.manage","rooms.manage","rooms.propose"]},
 "capital":{"host":"capital.bittrees.org","scope":"ecosystem.capital","resource":"project:capital","adminSurface":true,"roles":[],"extraActions":["snapshot.refresh"]},
 "news":{"host":"news.bittrees.org","scope":"ecosystem.news","resource":"project:news","adminSurface":true,"roles":["moderator","editor","admin","super_admin"]},
 "crm":{"host":"crm.bittrees.org","scope":"ecosystem.crm","resource":"project:crm","adminSurface":true,"roles":[]},
 "autonote":{"host":"autonote.bittrees.org","scope":"ecosystem.autonote","resource":"project:autonote","adminSurface":true,"roles":[]},
 "insights":{"host":"insights.bittrees.org","scope":"ecosystem.insights","resource":"project:insights","adminSurface":true,"roles":["administrator"]},
 "mercado":{"host":"mercado.bittrees.org","scope":"ecosystem.mercado","resource":"project:mercado","adminSurface":true,"roles":["owner","admin","dealer_manager","support","catalog_manager","offer_manager","vendor_manager"]},
 "kioski":{"host":"kioski.bittrees.org","scope":"ecosystem.kioski","resource":"project:kioski","adminSurface":true,"roles":["catalog_manager"],"extraActions":["role.email-admin","role.email-admin-manage"]},
 "adega":{"host":"adega.bittrees.org","scope":"ecosystem.adega","resource":"project:adega","adminSurface":true,"roles":["catalog_manager"],"extraActions":["role.email-admin","role.email-admin-manage"],"pendingEnrollment":true},
 "mail":{"host":"mail.bittrees.org","scope":"ecosystem.mail","resource":"project:mail","adminSurface":true,"roles":["super_admin","mail_admin","auditor"]},
 "tld":{"host":"bittrees-tld.vercel.app","scope":"ecosystem.tld","resource":"project:tld","adminSurface":true,"roles":[]},
 "mcp":{"host":"mcp.bittrees.org","scope":"ecosystem.mcp","resource":"project:mcp","adminSurface":true,"roles":["operations-viewer"]},
 "ai":{"host":"ai.bittrees.org","scope":"ecosystem.ai","resource":"project:ai","adminSurface":true,"roles":["operations-viewer"]},
 "wallet":{"host":"wallet.bittrees.org","scope":"ecosystem.wallet","resource":"project:wallet","adminSurface":true,"roles":["operations-viewer"]},
 "chat":{"host":"chat.bittrees.org","scope":"ecosystem.chat","resource":"project:chat","adminSurface":true,"roles":["operations-viewer"]},
 "roles":{"host":"roles.bittrees.org","scope":"ecosystem.roles","resource":"project:roles","adminSurface":true,"roles":["directory-viewer"],"extraActions":["directory.read"]},
 "agent":{"host":"agent.bittrees.org","scope":"ecosystem.agent","resource":"project:agent","adminSurface":true,"roles":["operations-viewer"]},
 "verse":{"host":"verse.bittrees.org","scope":"ecosystem.verse","resource":"project:verse","adminSurface":true,"roles":["operations-viewer"]},
 "bounties":{"host":"bounties.bittrees.org","scope":"ecosystem.bounties","resource":"project:bounties","adminSurface":true,"roles":["moderator"]},
 "bittrees-org":{"host":"bittrees.org","scope":"ecosystem.bittrees-org","resource":"project:bittrees-org","adminSurface":true,"roles":[]},
 "crypto-directory":{"host":"cd.bittrees.org","scope":"ecosystem.crypto-directory","resource":"project:crypto-directory","adminSurface":true,"roles":["editor","reviewer"]},
 "id-agent-control-center":{"host":"idacc.bittrees.org","scope":"ecosystem.id-agent-control-center","resource":"project:id-agent-control-center","adminSurface":true,"roles":[]},
 "nftfactory":{"host":"nftfactory.org","scope":"ecosystem.nftfactory","resource":"project:nftfactory","adminSurface":true,"roles":[]},
 "tcp":{"host":"tcp.bittrees.org","scope":"ecosystem.tcp","resource":"project:tcp","adminSurface":true,"roles":[]},
 "index":{"host":"index.bittrees.org","scope":"ecosystem.index","resource":"project:index","adminSurface":true,"roles":[]},
 "calendar":{"host":"calendar.bittrees.org","scope":"ecosystem.calendar","resource":"project:calendar","adminSurface":true,"roles":[]},
 "spacetrader":{"host":"captain.bittrees.org","scope":"ecosystem.spacetrader","resource":"project:spacetrader","adminSurface":true,"roles":[]},
 "bbrf-pt":{"host":"bbrf-pt.bittrees.org","scope":"ecosystem.bbrf-pt","resource":"project:bbrf-pt","adminSurface":true,"roles":[]},
 "ecrypt":{"host":"ecrypt.bittrees.org","scope":"ecosystem.ecrypt","resource":"project:ecrypt","adminSurface":true,"roles":[]},
 "cryptoalegre":{"host":"ca.bittrees.org","scope":"ecosystem.cryptoalegre","resource":"project:cryptoalegre","adminSurface":true,"roles":[]},
 "builders-advocacy-group":{"host":"buildersadvocacy.org","scope":"ecosystem.builders-advocacy-group","resource":"project:builders-advocacy-group","adminSurface":true,"roles":[]},
 "treeswap":{"host":"treeswap.bittrees.org","scope":"ecosystem.treeswap","resource":"project:treeswap","adminSurface":true,"roles":[]}
};
// Labels reflect established ENS names; enrollment never transfers ENS authority.
export const administrationDomain=project=>({'bittrees-org':'bittrees.eth','crypto-directory':'cryptodirectory.eth','id-agent-control-center':'idacc.bittrees.eth',nftfactory:'nftfactory.eth',spacetrader:'spacetrader.bittrees.eth',cryptoalegre:'cryptoalegre.bittrees.eth'}[project]||project+'.bittrees.eth');
// The public apex redirects to www; keep its signed authority-source ID unchanged.
export const administrationOrigin=project=>project==='builders-advocacy-group'?'https://www.buildersadvocacy.org':'https://'+ecosystemSources[project].host;
export const scopeFor=project=>ecosystemSources[project].scope;
export const resourceFor=project=>ecosystemSources[project].resource;
export function actionsFor(project){
 const {roles,adminSurface,extraActions=[]}=ecosystemSources[project];
 return [...extraActions,...(adminSurface?['project.admin']:[]),'tier.partner','tier.junior-partner','tier.associate',...roles.map(role=>'role.'+role.replaceAll('_','-'))];
}
export const ecosystemRequestMessage=r=>'Bittrees ecosystem authority request v1\n'+canonical(r);
export const ecosystemDecisionMessage=d=>'Bittrees ecosystem authority decision v1\n'+canonical(d);
export function verifyEcosystemSignature(message,signature,pem){
 try{const key=createPublicKey(pem);return key.asymmetricKeyType==='ed25519'&&typeof signature==='string'&&signature.length<=128&&verify(null,Buffer.from(message),key,Buffer.from(signature,'base64'));}catch{return false;}
}
// Use the same source-bound opaque identity as the signed assignment feed.
export function ecosystemSubject(project,kind,value,secret){
 if(kind==='wallet'){
  if(!/^0x[a-fA-F0-9]{40}$/.test(value))throw Error('Invalid verified wallet');
  return value.toLowerCase();
 }
 if(!['email','account'].includes(kind)||typeof value!=='string'||!value||value.length>512||!secret||secret.length<32)throw Error('Source identity unavailable');
 return 'subject:'+createHmac('sha256',secret).update(JSON.stringify([ecosystemSources[project].host,kind,value])).digest('hex');
}
export function verifyEcosystemDecision(envelope,request,pem,now=Date.now()){
 const d=envelope?.decision;
 if(!d||d.version!==1||d.issuer!=='https://roles.bittrees.org'||d.audience!==request.source||canonical(d.request)!==canonical(request)||!verifyEcosystemSignature(ecosystemDecisionMessage(d),envelope.signature,pem)||!Number.isSafeInteger(d.checkedAt)||!Number.isSafeInteger(d.expiresAt)||d.checkedAt>now+1000||d.expiresAt<=now||d.expiresAt<=d.checkedAt||d.expiresAt-d.checkedAt>MAX_DECISION_AGE||d.requiresPrivateOwnership!==true||typeof d.authoritative!=='boolean'||typeof d.enrolled!=='boolean'||!Array.isArray(d.actions)||new Set(d.actions).size!==d.actions.length||d.actions.some(a=>!actionsFor(request.project).includes(a))||(!d.authoritative&&d.actions.length))throw Error('Roles ecosystem decision rejected');
 if(d.unavailableTiers!==undefined&&(!Array.isArray(d.unavailableTiers)||new Set(d.unavailableTiers).size!==d.unavailableTiers.length||d.unavailableTiers.some(a=>!['tier.partner','tier.junior-partner','tier.associate'].includes(a)||d.actions.includes(a))))throw Error('Invalid tier availability');
 if(request.reviewerCandidates&&(!Array.isArray(d.reviewers)||new Set(d.reviewers).size!==d.reviewers.length||d.reviewers.some(w=>!request.reviewerCandidates.includes(w))||(!d.authoritative&&d.reviewers.length)))throw Error('Invalid reviewer routing');
 if(!request.reviewerCandidates&&d.reviewers!==undefined)throw Error('Unrequested reviewer routing');
 if(d.roleTemplates!==undefined&&(!request.includeRoleMetadata||request.project!=='workflow'||!d.authoritative||!d.actions.some(a=>['project.admin','role.roles-reviewer'].includes(a))||!Array.isArray(d.roleTemplates)||d.roleTemplates.length>300||d.roleTemplates.some(t=>!t||Object.keys(t).some(k=>!['id','name','description','scope','revision','baseRoleIds'].includes(k))||typeof t.id!=='string'||!/^[a-f0-9-]{36}$/.test(t.id)||typeof t.name!=='string'||!t.name.length||t.name.length>100||typeof t.description!=='string'||t.description.length>500||t.scope!=='project:workflow'||!Number.isSafeInteger(t.revision)||t.revision<1||!Array.isArray(t.baseRoleIds)||!t.baseRoleIds.length||t.baseRoleIds.length>20||t.baseRoleIds.some(id=>id!=='ecosystem.workflow.roles-reviewer'))))throw Error('Invalid scoped role metadata');
 validateAdministrationModel(d.administration,d,request);
 return d;
}
