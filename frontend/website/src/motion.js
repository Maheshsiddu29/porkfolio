const controls = document.querySelectorAll('.motion');
const root = document.documentElement;

for (const button of controls) {
  button.hidden = false;
  button.addEventListener('click', () => {
    const paused = root.toggleAttribute('data-motion-paused');
    for (const control of controls) {
      control.setAttribute('aria-pressed', String(paused));
      control.title = paused ? 'Resume animations' : 'Pause animations';
    }
  });
}
root.setAttribute('data-motion-ready', '');
