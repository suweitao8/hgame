import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { solidWire } from '../public/js/solid-wire.mjs';

test('solid wire keeps depth, follows skin and morphs, and restores original materials', () => {
  const mesh = new THREE.SkinnedMesh(new THREE.BoxGeometry(), [new THREE.MeshStandardMaterial()]);
  mesh.skeleton = new THREE.Skeleton([]);
  mesh.position.set(1,2,3);
  mesh.morphTargetInfluences = [0.25];
  const original = mesh.material;
  const view = solidWire([mesh]);
  view.set(true);
  view.set(true);
  assert.equal(mesh.children.length,1);
  const [lines] = mesh.children;
  mesh.updateMatrixWorld();
  assert.ok(lines.matrixWorld.equals(mesh.matrixWorld));
  assert.equal(lines.skeleton,mesh.skeleton);
  assert.equal(lines.morphTargetInfluences,mesh.morphTargetInfluences);
  assert.equal(lines.geometry,mesh.geometry);
  assert.equal(lines.material.wireframe,true);
  assert.equal(lines.material.depthTest,true);
  assert.equal(mesh.material.transparent,false);
  assert.equal(mesh.material.depthWrite,true);
  assert.equal(mesh.material.polygonOffset,true);
  view.set(false);
  assert.equal(mesh.material,original);
  assert.equal(mesh.children.length,0);
  view.set(true);
  view.dispose();
  assert.equal(mesh.material,original);
  assert.equal(mesh.children.length,0);
});
test('source edges preserve a quad without the glTF diagonal',()=>{
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1,1),new THREE.MeshStandardMaterial());
  const view = solidWire([mesh],[[-1,1,0],[1,1,0],[1,1,0],[1,-1,0],[1,-1,0],[-1,-1,0],[-1,-1,0],[-1,1,0]]);
  view.set(true);
  assert.equal(mesh.children[0].geometry.attributes.position.count,8);
  assert.equal(mesh.children[0].isLineSegments,true);
  view.dispose();
});

test('original quad follows the skeleton without introducing a diagonal',()=>{
  const g=new THREE.PlaneGeometry(1,1);
  g.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(new Uint16Array(16),4));
  g.setAttribute('skinWeight',new THREE.Float32BufferAttribute([1,0,0,0,1,0,0,0,1,0,0,0,1,0,0,0],4));
  const m=new THREE.SkinnedMesh(g,new THREE.MeshBasicMaterial());
  const b=new THREE.Bone();
  m.add(b);
  m.bind(new THREE.Skeleton([b]));
  const view=solidWire([m],[[-1,1,0],[1,1,0],[1,1,0],[1,-1,0],[1,-1,0],[-1,-1,0],[-1,-1,0],[-1,1,0]]);
  view.set(true);
  b.position.y=1;
  view.update(500);
  const lines=m.children.find(o=>o.isLineSegments);
  assert.equal(lines.geometry.index.count,8);
  assert.equal(lines.geometry.attributes.position.getY(0),1.5);
  view.dispose();
});

test('morph bounds do not invalidate matching rest edges',()=>{
  const g=new THREE.PlaneGeometry(1,1);
  g.morphTargetsRelative=true;
  g.morphAttributes.position=[new THREE.Float32BufferAttribute([0,.3,0,0,0,0,0,0,0,0,0,0],3)];
  const mesh=new THREE.Mesh(g,new THREE.MeshBasicMaterial());
  const view=solidWire([mesh],[[-.5,.5,0],[.5,.5,0],[.5,.5,0],[.5,-.5,0]]);
  assert.equal(view.originalEdges,true);
  view.set(true);
  mesh.morphTargetInfluences[0]=1;
  view.update(500);
  assert.ok(Math.abs(mesh.children[0].geometry.attributes.position.getY(0)-.8)<1e-5);
  view.dispose();
});
