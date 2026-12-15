import { logicalLines } from '../language/lines.ts';
import type { Program } from '../language/types.ts';
import type { Project } from '../project/project.ts';

export interface Breakpoint {
  file: string;
  line: number; // physical, one-based
  enabled: boolean;
  anchor: string;
  revision: string;
  repeated?: boolean;
  deleted?: boolean;
}
export interface Site {
  physical: number;
  logical: number;
  virtual: number;
  anchor: string;
  text: string;
  count: number;
  reason: 'empty'|'test'|'function'|'chain'|'cb'|'other'|'unused';
}

// Keep fingerprints rather than script commands in the persisted preferences.
export function sourceRevision(s:string) {
  let a=0x811c9dc5, b=5381;
  for(let i=0;i<s.length;i++) {
    a=Math.imul(a^s.charCodeAt(i),16777619);
    b=Math.imul(b,33)^s.charCodeAt(i);
  }
  return (a>>>0).toString(36)+'-'+(b>>>0).toString(36);
}

export function breakpointIndex(program:Program, project?:Project) {
  const nodes=new Map<number,string[]>();
  for(const chain of program.chains) for(const node of chain.nodes) {
    const list=nodes.get(node.line)??[];
    list.push(chain.name);
    nodes.set(node.line,list);
  }
  return (file:string,source:string)=>{
    const lines=new Map<number,Site>(), anchors=new Map<string,Site[]>();
    const reverse=project?.reverse.get(file);
    let scope:Site['reason']='other';
    for(const group of logicalLines(source)) {
      const physical=group.physical+1;
      const virtual=project ? reverse?.get(physical)??0 : group.line;
      const names=nodes.get(virtual);
      const text=group.text.trim();
      if(text && /^\S/.test(group.text))
        scope=/^function\s/.test(text)?'function':/^test\s/.test(text)?'test':'other';
      const reason=!text?'empty':project&&!reverse?'unused':scope!=='other'?scope:
        /^chain\s/.test(text)?'chain':/^cb\s*\(/.test(text)?'cb':'other';
      const anchor=names?sourceRevision(JSON.stringify([[...new Set(names)],text])):'';
      const site:Site={physical,logical:group.line,virtual,anchor,text,count:names?.length??0,reason};
      for(let i=0;i<group.count;i++) lines.set(physical+i,site);
      if(anchor) {
        const matches=anchors.get(anchor)??[];
        matches.push(site);
        anchors.set(anchor,matches);
      }
    }
    return {lines,anchors,revision:sourceRevision(source)};
  };
}
export type SourceIndex = ReturnType<ReturnType<typeof breakpointIndex>>;

export function binding(point:Breakpoint, index?:SourceIndex):Site|undefined {
  if(!index) return;
  const site=index.lines.get(point.line);
  if(point.revision===index.revision) return site?.anchor===point.anchor ? site : undefined;
  if(point.deleted || point.repeated) return;
  const matches=index.anchors.get(point.anchor);
  return matches?.length===1 ? matches[0] : undefined;
}

export function pointAt(file:string, site:Site, index:SourceIndex):Breakpoint {
  return {file,line:site.physical,anchor:site.anchor,enabled:true,revision:index.revision,
    repeated:(index.anchors.get(site.anchor)?.length??0)>1};
}
