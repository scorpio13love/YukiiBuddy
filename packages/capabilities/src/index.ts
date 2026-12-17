import type { Tool } from '../../harness/src/index.ts';
export type Capability = { id:string;version:string;kind:'skill'|'bundle'|'workbench'|'plugin';instructions?:string;dependencies?:{id:string;version:string}[];tools?:Tool[] };
/** Local trusted registrations only. Installing a manifest never grants an account or OS permission. */
export class CapabilityRegistry {
  #items=new Map<string,Capability>();
  register(item:Capability) {
    if(!/^[a-z][a-z0-9.-]*$/.test(item.id)||!/^\d+\.\d+\.\d+$/.test(item.version)) throw new Error('INVALID_PACKAGE');
    const key=`${item.id}@${item.version}`;
    if(this.#items.has(key)) throw new Error('PACKAGE_EXISTS');
    this.#items.set(key,item);
    return ()=>{this.#items.delete(key);};
  }
  list() {return [...this.#items.values()].map(({tools,...item})=>({...item,toolNames:(tools??[]).map(t=>t.name)}));}
  resolve(roots:{id:string;version:string}[]) {
    const active=new Set<string>(),done=new Set<string>(),versions=new Map<string,string>();const packages:Capability[]=[];
    const visit=(ref:{id:string;version:string})=>{
      const key=`${ref.id}@${ref.version}`;
      if(active.has(key)) throw new Error('PACKAGE_CYCLE');
      if(versions.has(ref.id)&&versions.get(ref.id)!==ref.version) throw new Error('PACKAGE_VERSION_CONFLICT');
      versions.set(ref.id,ref.version);if(done.has(key))return;
      const item=this.#items.get(key);if(!item)throw new Error('PACKAGE_MISSING');
      active.add(key);for(const dep of item.dependencies??[])visit(dep);active.delete(key);done.add(key);packages.push(item);
    };
    roots.forEach(visit);
    const tools=packages.flatMap(p=>p.tools??[]);
    if(new Set(tools.map(t=>t.name)).size!==tools.length)throw new Error('DUPLICATE_TOOL');
    return {packages:packages.map(p=>`${p.id}@${p.version}`),instructions:packages.map(p=>p.instructions??'').filter(Boolean).join('\n\n'),tools};
  }
}
