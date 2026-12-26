import './style.css'

const button = document.querySelector<HTMLButtonElement>('button')!
let count: number = 0
button.addEventListener('click', () => {
  button.textContent = 'Count ' + ++count
})
