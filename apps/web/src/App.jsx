import React from 'react'
import { BrowserRouter } from 'react-router-dom'
import { AuthProvider } from './auth/authProvider'
import { FriendsFeedProvider } from './friendsFeed/friendsFeedProvider'

import Router from './routes/Router'



const App = () => {
  return (
    <AuthProvider>
      <FriendsFeedProvider>
        <BrowserRouter>
          <Router />
        </BrowserRouter>
      </FriendsFeedProvider>
    </AuthProvider>

  )
}

export default App
