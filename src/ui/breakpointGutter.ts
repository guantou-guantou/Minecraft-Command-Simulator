import { RangeSet, StateEffect, StateField } from '@codemirror/state';
import { gutter, GutterMarker, type ViewUpdate } from '@codemirror/view';

export type Dot = 'enabled'|'disabled'|'pending';
export interface BreakpointEditor {
  execution?:number;
  dots: Map<number,Dot>;
  toggle: (line:number)=>void;
  edit: (update:ViewUpdate)=>void;
}
class DotMarker extends GutterMarker {
  readonly kind:Dot;
  constructor(kind:Dot){super();this.kind=kind;}
  toDOM() {
    const el=document.createElement('span');
    el.className='bpDot '+this.kind;
    if(this.kind==='pending') el.textContent='?';
    el.title='F9';
    return el;
  }
}
const markers={enabled:new DotMarker('enabled'),disabled:new DotMarker('disabled'),pending:new DotMarker('pending')};
export const setDots=StateEffect.define<Map<number,Dot>>();
const field=StateField.define<RangeSet<GutterMarker>>({
  create:()=>RangeSet.empty,
  update(value,tr) {
    for(const e of tr.effects) if(e.is(setDots)) {
      const ranges=[];
      for(const [n,kind] of e.value) if(n>=1 && n<=tr.newDoc.lines)
        ranges.push(markers[kind].range(tr.newDoc.line(n).from));
      return RangeSet.of(ranges,true);
    }
    return value.map(tr.changes);
  },
});
export function breakpointGutter(toggle:(line:number)=>void) {
  return [field,gutter({
    class:'cm-breakpoints',renderEmptyElements:true,markers:view=>view.state.field(field),
    domEventHandlers:{mousedown(view,line,event){
      if((event as MouseEvent).button!==0)return false;
      toggle(view.state.doc.lineAt(line.from).number);
      return true;
    }},
  })];
}
