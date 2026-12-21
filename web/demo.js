const buttons = [...document.querySelectorAll('.choose')];
const panels = [...document.querySelectorAll('.example')];
function show(key) {
  if (!panels.some((p) => p.id === key)) return;
  for (const button of buttons)
    button.setAttribute('aria-pressed', String(button.getAttribute('aria-controls') === key));
  for (const panel of panels) panel.hidden = panel.id !== key;
}
for (const button of buttons)
  button.addEventListener('click', () => show(button.getAttribute('aria-controls')));
if (buttons.length) show(buttons[0].getAttribute('aria-controls'));
