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
    let playing = false

    button.addEventListener('click', () => {
      playing = !playing
      image.src = playing ? animation : still
      button.textContent = playing ? 'Hide animation' : 'Show animation'
    })

    this.querySelector('.recording')?.append(button)
  }
}

if (!customElements.get('animated-recording')) {
  customElements.define('animated-recording', AnimatedRecording)
}
