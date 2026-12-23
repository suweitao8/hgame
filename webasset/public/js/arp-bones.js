import * as T from 'three';

// Blender bones point down local +Y. Preserve ARP tails even for twist and terminal bones.
export function octahedra(bones, stage) {
  const geometry = new T.BufferGeometry(), vertices = [], colors = [];
  const ring = [[.13,.18,0],[0,.18,.13],[-.13,.18,0],[0,.18,-.13]];
  for(let i=0;i<4;i++){
    const a=ring[i], b=ring[(i+1)%4];
    vertices.push(0,0,0,...a,...b,0,1,0,...b,...a);
    for(const value of [.36,.94]) for(let k=0;k<9;k++)colors.push(value);
  }
  geometry.setAttribute('position',new T.Float32BufferAttribute(vertices,3));
  geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  const material = new T.MeshBasicMaterial({vertexColors:true,side:T.DoubleSide,
    depthTest:false,depthWrite:false,toneMapped:false,transparent:true,forceSinglePass:true});
  const obj = new T.InstancedMesh(geometry,material,bones.length);
  obj.frustumCulled=false;
  obj.renderOrder=1000;
  const matrix=new T.Matrix4(), scale=new T.Vector3(), color=new T.Color();
  const select=document.createElement('select');
  select.id='model-joint';
  select.setAttribute('aria-label','逐骨检查');
  select.add(new Option('全部骨骼 · '+bones.length,''));
  bones.forEach((bone,i)=>select.add(new Option((i+1)+' · '+bone.userData.arpName,String(i))));
  select.style.cssText='position:absolute;top:10px;left:10px;z-index:2;max-width:70%;background:white;color:#213344;border:2px solid;border-radius:6px;padding:5px';
  stage.style.position='relative';
  stage.append(select);
  select.hidden=true;
  const entries=bones.map((bone,i)=>({bone,i}));
  function refresh(){
    const active=select.value;
    entries.sort((a,b)=>Number(String(a.i)===active)-Number(String(b.i)===active));
    entries.forEach(({bone,i},j)=>{
      const name=bone.userData.arpName;
      const shade=active!=='' ? (String(i)===active ? 0xffdf35 : 0x597281) :
        name.endsWith('.l')?0xffad43:name.endsWith('.r')?0x3de4ff:0xffffff;
      obj.setColorAt(j,color.setHex(shade));
    });
    obj.instanceColor.needsUpdate=true;
  }
  refresh();
  select.onchange=refresh;
  obj.updateBones=()=>{
    if(!obj.visible)return;
    entries.forEach(({bone,i},j)=>{
      const length=bone.userData.arpLength;
      const radius=String(i)===select.value?length*1.35:length;
      obj.setMatrixAt(j,matrix.copy(bone.matrixWorld).scale(scale.set(radius,length,radius)));
    });
    obj.instanceMatrix.needsUpdate=true;
  };
  obj.showBones=on=>{select.hidden=!on;obj.visible=on;};
  const release=obj.dispose.bind(obj);
  obj.dispose=()=>{select.remove();geometry.dispose();material.dispose();release();};
  return obj;
}
