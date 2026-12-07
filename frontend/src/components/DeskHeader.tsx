import { useState } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import { SpinnerIcon } from "./Icon";
import { useAuth } from "../auth/AuthContext";

const navClass = ({ isActive }: { isActive: boolean }) =>
  `desk-nav-link${isActive ? " active" : ""}`;

/** App header shared by the desk pages: brand, primary nav, user chip, logout. */
export function DeskHeader() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [loggingOut, setLoggingOut] = useState(false);

  const initials = user
    ? user.fullName
        .trim()
        .split(/\s+/)
        .map((part) => part[0])
        .slice(0, 2)
        .join("")
        .toUpperCase()
    : "?";

  const onLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
      navigate("/login", { replace: true });
    } finally {
      setLoggingOut(false);
    }
  };

  return (
    <header className="desk-header">
      <NavLink to="/dashboard" className="brand-mark">
        <span className="brand-badge brand-badge-light">S</span>
        <span className="desk-word">Studia</span>
      </NavLink>

      <nav className="desk-nav" aria-label="Primary">
        <NavLink to="/dashboard" className={navClass}>
          Dashboard
        </NavLink>
        <NavLink to="/courses" className={navClass}>
          Courses
        </NavLink>
      </nav>

      <div className="desk-user">
        <span className="desk-avatar" aria-hidden="true">
          {initials}
        </span>
        <button
          type="button"
          className="btn btn-ghost btn-compact"
          onClick={onLogout}
          disabled={loggingOut}
        >
          {loggingOut ? (
            <>
              <SpinnerIcon className="spin" />
              Signing out…
            </>
          ) : (
            "Log out"
          )}
        </button>
      </div>
    </header>
  );
}
