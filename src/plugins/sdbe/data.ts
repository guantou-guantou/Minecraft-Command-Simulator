export interface SdbePrereq {
  animation: string;
  /** The blend-out time argument of the command (0 everywhere but in the one that reads the left arm's map-hold offset). */
  blend: number;
  expression: string;
  controller: string;
}

/**
 * The 14 playanimation commands of the EX Edition prerequisite of SDBE (armor stand showing a block or item in each hand), as
 * the user supplied them (2026-12; "only for versions before Piglin Dawn" says the file they came in). Kept verbatim.
 */
export const SDBE_PREREQ: SdbePrereq[] = [
  { animation: "animation.zombie.swimming", blend: 0, controller: "smoothie1",
    expression: "v.rt=v.rt??-1;v.posz=v.posz??0;v.xrot=v.xrot??0;v.yrot=v.yrot??0;v.zrot=v.zrot??0;v.rotx=v.rotx??0;v.roty=v.roty??0;v.rotz=v.rotz??0;v.xpos=v.xpos??0;v.ypos=v.ypos??0;v.zpos=v.zpos??0;v.xzscale=v.xzscale??1;v.yscale=v.yscale??1;v.scale=v.scale??1;v.Lxbasepos=v.Lxbasepos??0;v.Lybasepos=v.Lybasepos??0;v.Lzbasepos=v.Lzbasepos??0;v.Rxbasepos=v.Rxbasepos??0;v.Rybasepos=v.Rybasepos??0;v.Rzbasepos=v.Rzbasepos??0;v.Txbasepos=v.Txbasepos??0;v.Tybasepos=v.Tybasepos??0;v.Tzbasepos=v.Tzbasepos??0;v.Lxrot=v.Lxrot??0;v.Lyrot=v.Lyrot??0;v.Lzrot=v.Lzrot??0;v.Rxrot=v.Rxrot??0;v.Ryrot=v.Ryrot??0;v.Rzrot=v.Rzrot??0;v.ex_xrot=v.ex_xrot??0;v.ex_yrot=v.ex_yrot??0;v.ex_zrot=v.ex_zrot??0;v.swim_amount=-v.zpos/9;v.sx=math.sin(v.Lxrot+v.ex_xrot);v.cx=math.cos(v.Lxrot+v.ex_xrot);v.sy=math.sin(v.Lyrot+v.ex_yrot);v.cy=math.cos(v.Lyrot+v.ex_yrot);v.sz=math.sin(v.Lzrot+v.ex_zrot);v.cz=math.cos(v.Lzrot+v.ex_zrot);v.D11=v.cy*v.cz;v.D12=v.cz*v.sy*v.sx-v.sz*v.cx;v.D13=v.cz*v.sy*v.cx+v.sz*v.sx;v.D21=v.cy*v.sz;v.D22=v.sz*v.sy*v.sx+v.cz*v.cx;v.D23=v.sz*v.sy*v.cx-v.cz*v.sx;v.D31=-v.sy;v.D32=v.cy*v.sx;v.D33=v.cy*v.cx;v.M11=-v.D11*0.70710678+v.D13*0.70710678;v.M21=-v.D21*0.70710678+v.D23*0.70710678;v.M31=-v.D31*0.70710678+v.D33*0.70710678;v.M22=-v.D21*0.24184476+v.D22*0.93969262-v.D23*0.24184476;v.M32=-v.D31*0.24184476+v.D32*0.93969262-v.D33*0.24184476;v.M23=-v.D21*0.66446302-v.D22*0.34202014-v.D23*0.66446302;v.M33=-v.D31*0.66446302-v.D32*0.34202014-v.D33*0.66446302;v.cl=math.clamp(v.M31,-1,1);v.L_ey=math.asin(-v.cl);v.L_ex=(math.abs(v.cl)<1)?math.atan2(-v.M32,v.M33):math.atan2(v.M23,v.M22);v.L_ez=(math.abs(v.cl)<1)?math.atan2(-v.M21,v.M11):0;v.L_dx=4.33722-v.D11*4.33722+v.D12*5.97629-v.D13*3.27683;v.L_dy=-5.97629-v.D21*4.33722+v.D22*5.97629-v.D23*3.27683;v.L_dz=3.27683-v.D31*4.33722+v.D32*5.97629-v.D33*3.27683;" },
  { animation: "animation.pillager.crossbow.charge", blend: 0, controller: "smoothie2",
    expression: "v.crossbow_charge=(v.L_ey+154.58)/25.78;" },
  { animation: "animation.parrot.moving", blend: 0, controller: "smoothie3",
    expression: "v.wing_flap=(variable.swim_amount*10+v.ypos-4)/0.3;" },
  { animation: "animation.warden.move", blend: 0, controller: "smoothie4",
    expression: "(math.abs(v.roty)==90)?{v.rotx=v.xrot+180;}:{v.rotx=v.rotx;};v.body_x_rot=-v.rotx-v.swim_amount*(90+query.target_x_rotation);v.body_z_rot=v.rotz;" },
  { animation: "animation.creeper.swelling", blend: 0, controller: "smoothie5",
    expression: "v.swelling_scale1=v.scale*v.xzscale*3.55506667;v.swelling_scale2=v.scale*v.yscale*3.55506667;" },
  { animation: "animation.player.move.arms", blend: 0, controller: "smoothie6",
    expression: "v.agent.armxrotationfactor=0;v.tcos0=-((-0.2+0.46153846*(math.abs(math.mod(query.modified_distance_moved,13)-6.5)-3.25))*query.modified_move_speed*57.3)+v.L_ex-195-math.lerp(-55.62,-90,v.crossbow_charge);" },
  { animation: "animation.player.attack.rotations", blend: 0, controller: "smoothie7",
    expression: "v.attack_body_rot_y=180+v.roty;" },
  { animation: "animation.player.first_person.map_hold_off_hand", blend: 1, controller: "smoothie8",
    expression: "v.short_arm_offset_left=16.23179454+v.tybasepos/3.55506667+v.lybasepos/3.55506667+v.L_dy;v.is_horizontal_splitscreen=2*(-14.776876064+v.lzbasepos/3.55506667+v.tzbasepos/3.55506667+v.L_dz);v.is_vertical_splitscreen=(5.52833518-2*v.is_horizontal_splitscreen-v.lxbasepos/3.55506667-v.txbasepos/3.55506667+v.L_dx)/8.7-0.042;" },
  { animation: "animation.parrot.dance", blend: 0, controller: "smoothie9",
    expression: "v.dance.x=v.xpos;v.dance.y=0;v.ys=math.sin(v.yrot-q.body_y_rotation(0));v.yc=math.cos(v.yrot-q.body_y_rotation(0));v.xs=math.sin(v.xrot);v.xc=math.cos(v.xrot);v.zs=math.sin(v.zrot);v.zc=math.cos(v.zrot);v.rotx=math.atan2(v.yc*v.xs+v.ys*v.zs*v.xc,v.yc*v.xc-v.ys*v.zs*v.xs);v.roty=math.asin(v.ys*v.zc);v.rotz=math.atan2(v.zs,v.yc*v.zc);" },
  { animation: "animation.agent.move", blend: 0, controller: "smoothie10",
    expression: "v.agent.movespeedscalar=0;v.agent.easein=0;v.agent.armzrotation=-7.5-v.L_ez-v.swim_amount*2.865*(math.cos(q.life_time*103.13244)+1)+24.34335086*v.swim_amount;" },
  { animation: "animation.humanoid.melee_spear_use", blend: 0, controller: "smoothie11",
    expression: "v.tp_melee_spear_base_arm_rotation_x=0;v.tp_melee_spear_use_arm_rotation_x=0;v.tp_melee_spear_use_arm_rotation_y=0;v.tp_melee_spear_use_arm_rotation_z=0;v.sx=math.sin(v.Rxrot+v.ex_xrot);v.cx=math.cos(v.Rxrot+v.ex_xrot);v.sy=math.sin(v.Ryrot+v.ex_yrot+180);v.cy=math.cos(180+v.Ryrot+v.ex_yrot);v.sz=math.sin(v.Rzrot+v.ex_zrot);v.cz=math.cos(v.Rzrot+v.ex_zrot);v.D11=v.cy*v.cz;v.D12=v.cz*v.sy*v.sx-v.sz*v.cx;v.D13=v.cz*v.sy*v.cx+v.sz*v.sx;v.D21=v.cy*v.sz;v.D22=v.sz*v.sy*v.sx+v.cz*v.cx;v.D23=v.sz*v.sy*v.cx-v.cz*v.sx;v.D31=-v.sy;v.D32=v.cy*v.sx;v.D33=v.cy*v.cx;v.M11=-v.D11*0.70710678+v.D13*0.70710678;v.M21=-v.D21*0.70710678+v.D23*0.70710678;v.M31=-v.D31*0.70710678+v.D33*0.70710678;v.M22=-v.D21*0.24184476+v.D22*0.93969262-v.D23*0.24184476;v.M32=-v.D31*0.24184476+v.D32*0.93969262-v.D33*0.24184476;v.M23=-v.D21*0.66446302-v.D22*0.34202014-v.D23*0.66446302;v.M33=-v.D31*0.66446302-v.D32*0.34202014-v.D33*0.66446302;v.cl=math.clamp(v.M31,-1,1);v.R_ey=math.asin(-v.cl);v.R_ex=(math.abs(v.cl)<1)?math.atan2(-v.M32,v.M33):math.atan2(v.M23,v.M22);v.R_ez=(math.abs(v.cl)<1)?math.atan2(-v.M21,v.M11):0;v.R_dx=3.03555-v.D11*3.03555+v.D12*0.74931-v.D13*3.0358;v.R_dy=-0.74931-v.D21*3.03555+v.D22*0.74931-v.D23*3.0358;v.R_dz=3.0358-v.D31*3.03555+v.D32*0.74931-v.D33*3.0358;v.tp_melee_spear_use_item_rotation_x=v.R_ex-45;" },
  { animation: "animation.player.first_person.map_hold_main_hand", blend: 0, controller: "smoothie12",
    expression: "v.first_person_item_rotation_factor=0;v.is_horizontal_splitscreen=v.is_horizontal_splitscreen??0;v.is_vertical_splitscreen=v.is_vertical_splitscreen??0;v.short_arm_offset_right=8.25+v.is_horizontal_splitscreen;" },
  { animation: "animation.player.first_person.melee_spear_use", blend: 0, controller: "smoothie13",
    expression: "v.sign=math.sign(v.rt);v.fp_melee_spear_use_item_rotation_y=v.R_ey-55;v.fp_melee_spear_use_item_rotation_z=v.R_ez+12.5;v.fp_melee_spear_use_item_position_x=(-11.55041070-v.Rxbasepos/3.55506667-v.sign*v.Txbasepos/3.55506667+v.R_dx)/0.75+1.1865+v.is_vertical_splitscreen;v.fp_melee_spear_use_item_position_y=(9.75253660+v.Rybasepos/3.55506667+v.sign*v.Tybasepos/3.55506667+v.R_dy)/0.75-2.89184211;v.fp_melee_spear_use_item_position_z=(-4.04713283+v.Rzbasepos/3.55506667+v.sign*v.Tzbasepos/3.55506667+v.R_dz)/0.75-1.6515;" },
  { animation: "animation.piglin.sword.attack", blend: 0, controller: "smoothie14",
    expression: "v.z_bob=0;v.attack2=9.55;v.attack=v.attack2*5.5-250;v.x_bob=0;" },
];
