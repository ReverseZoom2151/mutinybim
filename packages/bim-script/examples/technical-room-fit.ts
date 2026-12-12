// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, documents, equipment, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "opening", "wall"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, {name:"Technical room sample",elevation:units.mm(0)});
    const pt = (x:number,y:number) => ({x:units.mm(x),y:units.mm(y)});
    const type = parts.part("Sample service cabinet", {type:"Plan-fit training",category:"mechanical_equipment"});
    type.box({length:units.mm(800),width:units.mm(700),height:units.mm(850)});
    type.connector("front", {id:"in",label:"Inlet",shape:"rect",width:units.mm(300),height:units.mm(200),domain:"duct",systemKind:"return_air"});
    type.clearance({id:"service",name:"Sample service access",purpose:"service_access",face:"front",depth:units.mm(800)});
    const typeId = ctx.id("technical-unit");
    ctx.edit({type:"save_part_types",label:"Sample service cabinet",types:[{typeId,definition:type.build()}]});
    const unit = equipment.place(ctx, {level,type:typeId,mark:"TF-SAMPLE-01",at:pt(1500,1000),height:units.mm(0),rotationDeg:0});
    const generous = building.space(ctx,{level,number:"TF-A",name:"Wide alcove",outline:[pt(0,-500),pt(3200,-500),pt(3200,2400),pt(0,2400)]});
    const tight = building.space(ctx,{level,number:"TF-B",name:"Tight alcove",outline:[pt(0,-500),pt(2450,-500),pt(2450,2400),pt(0,2400)]});
    // One door in the back wall. Each option declares the same way out: across to the door, then up to its inside face.
    const wall = building.wall(ctx,{level,from:pt(0,2400),to:pt(3200,2400),thickness:units.mm(200),height:units.mm(2700)});
    const door = building.door(ctx,{wall,along:units.mm(2700),width:units.mm(900),height:units.mm(2100),mark:"TF-D1"});
    const removal = {doorId:door,pathMm:[{x:1500,y:1000},{x:2700,y:1000},{x:2700,y:2300}],hinge:"end" as const,swingsTo:"right" as const};
    const sheet = documents.sheet(ctx,{number:"Q-992",name:"Sample technical room fit",titleBlock:"ansi_b_mutinybim"});
    const review = documents.technicalRoomFit(ctx,{equipmentId:unit.id,drawingBasisIds:[sheet],inletIds:["in"],clearanceIds:["service"],
      variants:[{name:"Wide option",regionId:generous,removal},{name:"Tight option",regionId:tight,removal}]});
    ctx.report("Technical room fit, plan evidence only",review);
    ctx.note({publicNote:"Created one synthetic equipment instance and two plan alternatives. Compare the blocked option with the one that has no modeled conflict in plan. Actual opening, height, turning and floor capacity are not checked."});
    ctx.label("Compare one fixed cabinet across two actual plan regions");
  },
});
