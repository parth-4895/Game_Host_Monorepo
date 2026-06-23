// pages/Login.jsx
import { useAuth } from '../../auth/authContext'
import { useState } from 'react'

export default function Login() {
    const { login } = useAuth()
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState(null)

    async function handleLogin() {
        setLoading(true)
        setError(null)
        try {
            await login()
            // no need to navigate — onAuthStateChange in AuthProvider
            // will update status to 'authenticated', which triggers
            // PublicOnlyRoute to redirect to '/' automatically
        } catch (err) {
            setError(err.message)
            setLoading(false)
        }
    }

    return (
        <div>
            <h1>Game Portal</h1>
            <button onClick={handleLogin} disabled={loading}>
                {loading ? 'Signing in...' : 'Continue with Google'}
            </button>
            {error && <p>{error}</p>}
        </div>
    )
}