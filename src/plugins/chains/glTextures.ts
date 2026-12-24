import { commandBlockTextures, type Kind } from './textures.ts';

/** The canvas image for a texture key of `scene3d.ts` (command block faces, solid colours, number labels). */
export function textureCanvas(key: string): HTMLCanvasElement | null {
  const [type, a, b, c] = key.split(':');
  const canvas = document.createElement('canvas');
  if (type === 'cb') {
    const tex = commandBlockTextures(a as Kind, b === '1')[c as 'front' | 'back' | 'side'];
    canvas.width = 16;
    canvas.height = 16;
    const g = canvas.getContext('2d')!;
    const img = g.createImageData(16, 16);
    tex.forEach((row, y) => row.forEach((p, x) => img.data.set([...p, 255], (y * 16 + x) * 4)));
    g.putImageData(img, 0, 0);
    return canvas;
  }
  if (type === 'solid') {
    canvas.width = 1;
    canvas.height = 1;
    const g = canvas.getContext('2d')!;
    g.fillStyle = a;
    g.fillRect(0, 0, 1, 1);
    return canvas;
  }
  if(type==='debug'){
    canvas.width=96;
    canvas.height=64;
    const g=canvas.getContext('2d')!;
    const both=a!=='none' && b==='next';
    if(a!=='none'){
      g.beginPath();
      g.arc(both?25:48,32,19,0,Math.PI*2);
      g.strokeStyle='#27161a';g.lineWidth=11;g.stroke();
      g.strokeStyle=g.fillStyle='#ff5359';g.lineWidth=6;g.stroke();
      if(a==='on')g.fill();
    }
    if(b==='next'){
      g.translate(both?71:48,32);
      g.beginPath();g.moveTo(-17,-23);g.lineTo(19,0);g.lineTo(-17,23);g.closePath();
      g.strokeStyle='#332815';g.lineWidth=7;g.stroke();
      g.fillStyle='#ffcf54';g.fill();
    }
    return canvas;
  }
  if (type === 'num') {
    canvas.width = 80;
    canvas.height = 40;
    const g = canvas.getContext('2d')!;
    g.fillStyle = 'rgba(0,0,0,0.75)';
    g.fillRect(0, 0, 80, 40);
    g.fillStyle = '#ffd34a';
    g.font = 'bold 28px Consolas, Menlo, monospace';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(a, 40, 21);
    return canvas;
  }
  return null;
}
