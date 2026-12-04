/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  asElementId, asRevision, coordinationElementInput, coordinationResponsibilityMatrix, decideCoordinationItem, DEFAULT_SETTINGS,
  draftCoordinationResponsibilities, type CoordinationItemDraft, type CoordinationResponsibilityScope, type ModelState,
} from "../src";

const start: ModelState = {modelId:"responsibility-demo",revision:asRevision(4),settings:DEFAULT_SETTINGS,connections:[],elements:{
  zone: {id:asElementId("zone"),version:1,authoredRev:{},kind:"zone",purpose:"structural_load_area",name:"Foundation zone",spaceIds:[],bounds:{kind:"spaces",spaceIds:[]}},
  sheet: {id:asElementId("sheet"),version:2,authoredRev:{},kind:"sheet",number:"Q-1",title:"Supplier sketch",viewIds:[]},
}};
const subject = coordinationElementInput(start, "main", asElementId("sheet"))!;
const item: CoordinationItemDraft = {kind:"finding",id:"foundation",title:"Foundation interface",discipline:"structure",ownerId:"lead",
  inputs:[subject],location:{modelId:start.modelId,levelId:"L1",atMm:{x:10,y:15,z:0}}};
const scope: Omit<CoordinationResponsibilityScope,"zone"> & {zoneId:string;lineageId:string} = {
  zoneId:"zone",lineageId:"main",
  parties:[{id:"supplier",name:"Sample Supplier"},{id:"customer",name:"Sample Customer"}],
  claims:[
    {role:"supply",state:"unresolved",candidates:["supplier","customer"],note:"No final supply allocation."},
    {role:"design",state:"named",partyId:"customer",note:"Nominated designer in the current project."},
    {role:"install",state:"unresolved",candidates:["customer"],note:"Awaiting installation scope."},
    {role:"verify",state:"unresolved",candidates:[],note:"No independent reviewer selected."},
  ],
  deliverables:[{id:"reactions",name:"Equipment reaction schedule",role:"design",state:"missing"},
    {id:"sketch",name:"Location sketch",role:"supply",state:"received",evidence:subject}],
};

it("reports current accepted assignments without choosing between two unresolved parties", () => {
  const pending = draftCoordinationResponsibilities(start,item,scope);
  const [unreviewed] = coordinationResponsibilityMatrix([pending],pending.basis.inputs);
  expect(unreviewed?.roles[1]).toMatchObject({role:"design",status:"needs_review",responsible:null,candidates:[{id:"customer"}]});
  const accepted = decideCoordinationItem(pending,{kind:"accepted",expectedBasisId:pending.basisId,expectedVersion:0,decidedBy:"Sample Reviewer",
    decidedAt:"2026-12-04T00:00:00Z",note:"Reviewed the nominated designer; left the supply question outstanding."},pending.basis.inputs);
  expect(coordinationResponsibilityMatrix([accepted],pending.basis.inputs)).toMatchObject([{
    itemId:"foundation",zone:{elementId:"zone"},standing:"accepted",roles:[
      {role:"supply",status:"unresolved",responsible:null,candidates:[{id:"supplier"},{id:"customer"}]},
      {role:"design",status:"resolved",responsible:{id:"customer"},candidates:[]},
      {role:"install",status:"unresolved",responsible:null},{role:"verify",status:"unresolved",responsible:null},
    ],deliverables:[{id:"reactions",state:"missing"},{id:"sketch",state:"received",evidence:subject}],
  }]);
  const revised = pending.basis.inputs.map((row) => row.kind === "element" && row.elementId === "zone" ? {...row,elementVersion:2} : row);
  expect(coordinationResponsibilityMatrix([accepted],revised)[0]).toMatchObject({standing:"stale",
    roles:expect.arrayContaining([{role:"design",status:"needs_review",responsible:null,candidates:[{id:"customer",name:"Sample Customer"}], note:"Nominated designer in the current project."}]),
    deliverables:[{id:"reactions",state:"missing"},{id:"sketch",state:"needs_review"}]});
});

it("requires a real zone, each explicit role, and exact received evidence", () => {
  expect(() => draftCoordinationResponsibilities(start,item,{...scope,zoneId:"sheet"})).toThrow(/native zone/);
  expect(() => draftCoordinationResponsibilities(start,item,{...scope,claims:scope.claims.slice(1)})).toThrow(/supply, design, install and verify/);
  expect(() => draftCoordinationResponsibilities(start,item,{...scope,deliverables:[{
    id:"proposal",name:"Proposal",role:"supply",state:"received",evidence:{...subject,elementVersion:77},
  }]})).toThrow(/received input/);
});
