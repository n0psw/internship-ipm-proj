import { NavLink, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'

export default function Navbar({ onAddClick }) {
  const { user, logout } = useAuth()
  const navigate = useNavigate()

  const handleLogout = () => {
    logout()
    navigate('/login')
  }

  return (
    <header className="topbar">
      <div className="topbar-inner">
        <div className="topbar-left">
          <span className="wordmark">Internship Tracker</span>
          <nav className="topnav" aria-label="Main">
            <NavLink to="/dashboard" id="nav-tracker">My applications</NavLink>
            <NavLink to="/board" id="nav-board">Community board</NavLink>
            <NavLink to="/cv" id="nav-cv">CV Lab</NavLink>
          </nav>
        </div>
        <div className="topbar-right">
          <span className="topbar-user">{user?.name}</span>
          <button id="btn-logout" className="link-btn" onClick={handleLogout}>
            Sign out
          </button>
          {onAddClick && (
            <button id="btn-add-application" className="btn btn-primary" onClick={onAddClick}>
              New application
            </button>
          )}
        </div>
      </div>
    </header>
  )
}
