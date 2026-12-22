/** Lets the user pick one of the options; null when cancelled. `labels` are the confirm and the cancel button. */
export async function pick(message: string, options: string[], labels: [string, string]): Promise<string | null> {
  const select = document.createElement('select');
  select.setAttribute('aria-label', message);
  select.append(...options.map((o) => new Option(o, o)));
  return (await choose(message, labels, select)) === 0 ? select.value : null;
}

/**
 * A modal box with a message and buttons, like the desktop's warning box: resolves to the index of the button pressed;
 * Escape or closing the box counts as the last button.
 */
export function choose(message: string, buttons: string[], extra?: HTMLElement): Promise<number> {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'projectdialog webchoose';
    const text = document.createElement('pre');
    text.textContent = message;
    const footer = document.createElement('footer');
    footer.append(document.createElement('span'));
    let picked = buttons.length - 1;
    buttons.forEach((label, i) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.onclick = () => { picked = i; dialog.close(); };
      footer.append(b);
    });
    dialog.append(text, ...(extra ? [extra] : []), footer);
    dialog.addEventListener('close', () => { dialog.remove(); resolve(picked); });
    document.body.append(dialog);
    dialog.showModal();
    (footer.querySelector('button') as HTMLButtonElement | null)?.focus();
  });
}
