import React from 'react'

const LoadingScreen = () => {
    return (
        <div className='absolute inset-0 bg-black/50 flex items-center justify-center'>
            <h1 className='text-white text-3xl font-bold'>Loading...</h1>
        </div>
    )
}

export default LoadingScreen