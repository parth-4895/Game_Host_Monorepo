import React from 'react';

const GameCard = ({ image, title, developer, tag, price }) => {
    const isFree = price.toLowerCase() === 'free';
    
    return (
        <div className="bg-white rounded-[20px] overflow-hidden border border-gray-100 hover:shadow-lg transition-all duration-300 cursor-pointer group flex flex-col h-full shadow-sm hover:-translate-y-1">
            <div className="h-40 overflow-hidden relative">
                <img 
                    src={image} 
                    alt={title} 
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-700 ease-out"
                />
            </div>
            <div className="p-5 flex flex-col flex-1">
                <h3 className="font-bold text-gray-900 text-[17px] mb-1">{title}</h3>
                <p className="text-[13px] text-gray-500 mb-4">{developer}</p>
                
                <div className="flex items-center justify-between mt-auto pt-2">
                    <span className="bg-gray-100 text-gray-600 text-[11px] font-bold tracking-wide px-3 py-1.5 rounded-md uppercase">
                        {tag}
                    </span>
                    <span className={`font-bold text-[15px] ${isFree ? 'text-[#7c3aed]' : 'text-[#7c3aed]'}`}>
                        {isFree ? 'Free' : price}
                    </span>
                </div>
            </div>
        </div>
    );
};

export default GameCard;
