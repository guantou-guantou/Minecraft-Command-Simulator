/**
 * Height a canvas may have when the view sits in the centre scene slot (it then fills the slot instead of using a fixed
 * height): the slot's height minus everything else the panel shows. Null outside the slot, where the usual fixed size applies.
 */
export function fillHeight(el: HTMLElement, canvas: HTMLElement | null): number | null {
  const slot = el.closest('.sceneslot') as HTMLElement | null;
  const root = slot?.firstElementChild as HTMLElement | null | undefined;
  if (!slot || !root) return null;
  const overhead = root.offsetHeight - (canvas?.offsetHeight ?? 0);
  const cs = getComputedStyle(slot);
  const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  return Math.max(240, Math.floor(slot.clientHeight - pad - overhead - 14));
}
