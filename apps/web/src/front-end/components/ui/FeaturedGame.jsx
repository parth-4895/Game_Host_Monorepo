import React from 'react';
import { Bookmark, Clock, Heart } from 'lucide-react';
import skywardOdysseyImg from '../../../assets/images/skyward_odyssey_1782210851307.png';

const FeaturedGame = () => {
    return (
        <div className="w-full h-[480px] rounded-[32px] overflow-hidden relative flex shadow-md border border-gray-100 bg-white group">
            {/* Image side */}
            <div className="w-2/3 h-full relative overflow-hidden">
                <img 
                    src={skywardOdysseyImg} 
                    alt="Skyward Odyssey" 
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-[1000ms] ease-out"
                />
                <div className="absolute inset-0 bg-gradient-to-r from-transparent to-black/20 mix-blend-multiply"></div>
                {/* Top overlay icons */}
                <div className="absolute top-6 right-6 flex space-x-3 text-white/90">
                    <button className="p-2.5 bg-black/40 hover:bg-black/60 backdrop-blur-md rounded-full transition-colors">
                        <Bookmark size={20} className="fill-transparent" />
                    </button>
                    <button className="p-2.5 bg-black/40 hover:bg-black/60 backdrop-blur-md rounded-full transition-colors">
                        <Clock size={20} />
                    </button>
                </div>
            </div>

            {/* Content side */}
            <div className="w-1/3 p-10 flex flex-col justify-center relative z-10 bg-white">
                <div className="bg-[#4ade80]/20 text-[#15803d] font-bold text-[11px] tracking-widest px-3 py-1.5 rounded-md w-fit mb-6">
                    FEATURED
                </div>
                <h2 className="text-[40px] font-extrabold text-gray-900 leading-[1.1] mb-5 tracking-tight">
                    Skyward<br/>Odyssey
                </h2>
                <p className="text-[15px] text-gray-500 leading-relaxed mb-10">
                    Embark on a vibrant journey through fractured floating islands. Master fluid movement and uncover ancient secrets in this critically acclaimed platformer.
                </p>
                <div className="flex space-x-3 mt-auto">
                    <button className="flex-1 bg-[#7c3aed] hover:bg-[#6d28d9] text-white font-semibold py-4 rounded-xl transition-colors shadow-lg shadow-[#7c3aed]/30 text-[15px]">
                        Get for $14.99
                    </button>
                    <button className="p-4 border border-gray-200 text-gray-400 hover:text-red-500 hover:border-red-200 hover:bg-red-50 rounded-xl transition-all group/btn">
                        <Heart size={24} className="group-hover/btn:fill-red-500" />
                    </button>
                </div>
            </div>
        </div>
    );
};

export default FeaturedGame;
