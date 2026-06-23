import React from 'react';

const Pill = ({ active, children }) => {
    return (
        <button className={`px-5 py-2 rounded-full text-sm font-medium transition-colors border ${
            active 
                ? 'bg-[#7c3aed] text-white border-[#7c3aed]' 
                : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50 hover:border-gray-300'
        }`}>
            {children}
        </button>
    );
};

export default Pill;
