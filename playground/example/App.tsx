import { useState } from 'react'
import Landscape from './Landscape'
import { trails } from './trails'
import './styles.css'

export default function App() {
  const [index, setIndex] = useState(0)
  const [saved, setSaved] = useState<number[]>([])
  const trip = trails[index]
  const favorite = saved.includes(index)

  function move(by: number) {
    const next = (index + by + trails.length)
      % trails.length
    setIndex(next)
    console.log('Exploring', trails[next].name)
  }

  function toggle() {
    setSaved(favorite
      ? saved.filter(id => id !== index)
      : [...saved, index])
    console.log(favorite ? 'Removed' : 'Saved', trip.name)
  }

  return (
    <main>
      <article>
        <Landscape theme={trip.theme} />
        <button className="heart" onClick={toggle}
          aria-pressed={favorite} aria-label="Save trail">
          <svg viewBox="0 0 24 24">
            <path d="M20.8 5.7a5.5 5.5 0 0 0-7.8 0l-1 1-1-1a5.5 5.5 0 1 0-7.8 7.8l8.8 8 8.8-8a5.5 5.5 0 0 0 0-7.8Z" />
          </svg>
        </button>
        <section>
          <small>{trip.place}</small>
          <h1>{trip.name}</h1>
          <footer>
            <span>Distance<b>{trip.distance}</b></span>
            <span>Duration<b>{trip.duration}</b></span>
            <span>Difficulty<b>{trip.level}</b></span>
          </footer>
        </section>
      </article>

      <nav>
        <button onClick={() => move(-1)} aria-label="Previous trail">←</button>
        {trails.map((t, i) =>
          <i key={t.name} className={i === index ? 'active' : ''} />
        )}
        <button onClick={() => move(1)} aria-label="Next trail">→</button>
      </nav>
    </main>
  )
}
