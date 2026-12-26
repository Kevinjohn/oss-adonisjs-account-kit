import '../styles/animated-recording.css'

class AnimatedRecording extends HTMLElement {
  connectedCallback() {
    const image = this.querySelector('.recording img')
    const animation = this.dataset.animation
    const still = image?.getAttribute('src')

    if (!image || !animation || !still || this.querySelector('button')) return

    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = 'Show animation'
    button.setAttribute('aria-pressed', 'false')

    button.addEventListener('click', () => {
      const showingAnimation = button.getAttribute('aria-pressed') !== 'true'
      image.src = showingAnimation ? animation : still
      button.textContent = showingAnimation ? 'Hide animation' : 'Show animation'
      button.setAttribute('aria-pressed', String(showingAnimation))
    })

    this.querySelector('.recording')?.append(button)
  }
}

if (!customElements.get('animated-recording')) {
  customElements.define('animated-recording', AnimatedRecording)
}
