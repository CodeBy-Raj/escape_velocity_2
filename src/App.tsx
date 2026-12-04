import LibraryView from './pages/LibraryView'
import OverlayView from './pages/OverlayView'

export default function App() {
  const view = new URLSearchParams(window.location.search).get('view')
  return view === 'overlay' ? <OverlayView /> : <LibraryView />
}
