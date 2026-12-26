import './style.css'

function Counter() {
  const [count, setCount] = React.useState(0)
  return <main>
    <p>Rattlebuild · React 18</p>
    <h1>Ready to build.</h1>
    <button onClick={() => setCount(count + 1)}>Count {count}</button>
  </main>
}

ReactDOM.createRoot(document.getElementById('app')!).render(<Counter />)
