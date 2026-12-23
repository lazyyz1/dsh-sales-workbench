import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareOfficeExternalPanels } from '../deploy/linux/office-external-panels.mjs';

test('media sidebar responds to grants, revocations and outages without changing the current sales selection', async t=>{
  const root=mkdtempSync(join(tmpdir(),'panel-check-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  prepareOfficeExternalPanels(root,'P-test',['sales','media']);
  let plugin,refresh,listener,visible=false,broken=false,panel='sales-mine';
  const registered=new Set(),targets=[];
  const window={
    __ModuleLoader__:{load(bundle){plugin=bundle.factory();}},
    addEventListener(name,fn){if(name==='focus')refresh=fn;},
    removeEventListener(){refresh=null;},
    location:{assign(href){targets.push(href);}}
  };
  runInNewContext(readFileSync(join(root,'office-external-panels/client.js'),'utf8'),{
    window, document:{hidden:false},AbortSignal,setInterval:()=>1,clearInterval(){},
    async fetch(path){assert.equal(path,'/office-api/media-entry');if(broken)throw Error('offline');return Response.json({visible});}
  });
  const dispose=plugin.apply({
    layout:{panelInfo:{subscribe(fn){listener=fn;return ()=>{listener=null;};},getSnapshot:()=>({activePanelId:panel})}},
    slots:{inject:(_name,fn)=>fn(),register(opt){registered.add(opt.name);return ()=>registered.delete(opt.name);}}
  });
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(registered.size,0);
  visible=true;await refresh();await refresh();
  assert.equal(registered.size,2);listener();assert.equal(targets.length,0);
  visible=false;await refresh();
  assert.equal(registered.size,0);assert.equal(listener,null);
  visible=true;await refresh();broken=true;await refresh();
  assert.equal(registered.size,0);assert.equal(targets.length,0);
  broken=false;await refresh();panel='media-workbench';listener();
  assert.deepEqual(targets,['/media']);dispose();
  assert.equal(registered.size,0);assert.equal(refresh,null);
});
