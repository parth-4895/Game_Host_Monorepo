import { Routes, Route, Navigate } from "react-router-dom";
import { useAuth } from "../auth/authContext";
import LoadingScreen from "../front-end/pages/LoadingScreen";
import Login from "../front-end/pages/Login";
import Home from "../front-end/pages/Home";
import Match from "../front-end/pages/Match";
import Profile from "../front-end/pages/Profile";
import Store from "../front-end/pages/Store";




export default function Router() {
    const { status } = useAuth();
    function ProtectedRoutes({ children }) {
        if (status == 'loading') {
            return <LoadingScreen />

        }
        if (status === 'unauthenticated') {
            return <Navigate to="/login" replace />
        }
        return children
    }

    function PublicOnlyRoute({ children }) {
        const { status } = useAuth()
        if (status === 'loading') return <LoadingScreen />
        if (status === 'authenticated') return <Navigate to="/" replace />
        return children
    }


    return (
        <Routes>
            <Route path="/login" element={
                <PublicOnlyRoute><Login /></PublicOnlyRoute>
            } />
            <Route path="/" element={
                <ProtectedRoutes><Home /></ProtectedRoutes>
            } />
            <Route path="/play/:gameId" element={
                <ProtectedRoutes><Match /></ProtectedRoutes>
            } />
            <Route path="/profile" element={
                <ProtectedRoutes><Profile /></ProtectedRoutes>
            } />
            <Route path="/store" element={
                <ProtectedRoutes><Store /></ProtectedRoutes>
            } />

        </Routes>
    )
}