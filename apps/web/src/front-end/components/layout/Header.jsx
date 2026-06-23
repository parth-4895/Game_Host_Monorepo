import React from 'react';
import { Search, Bell } from 'lucide-react';

const Header = () => {
    return (
        <header className="h-20 bg-white flex items-center justify-between px-8 border-b border-gray-100 shrink-0 sticky top-0 z-10">
            <div className="flex-1 flex justify-center max-w-2xl mx-auto">
                <div className="relative w-full">
                    <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400" size={20} />
                    <input 
                        type="text" 
                        placeholder="Search games, creators, tags..." 
                        className="w-full bg-[#f9fafb] border border-transparent hover:border-gray-200 focus:bg-white focus:border-[#7c3aed] text-gray-800 rounded-full py-3 pl-12 pr-4 focus:outline-none transition-all shadow-sm"
                    />
                </div>
            </div>
            <div className="ml-6 flex items-center">
                <button className="p-2 text-gray-600 hover:bg-gray-100 rounded-full transition-colors relative">
                    <Bell size={22} />
                    <span className="absolute top-2 right-2 w-2 h-2 bg-red-500 rounded-full border-2 border-white"></span>
                </button>
            </div>
        </header>
    );
};

export default Header;
