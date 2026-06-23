import React from 'react';
import { Compass, Library, Users, Settings, Upload, Gamepad2 } from 'lucide-react';

const Sidebar = () => {
    return (
        <div className="w-64 h-screen bg-[#f9fafb] flex flex-col border-r border-gray-200 shrink-0">
            {/* Logo */}
            <div className="p-6 flex items-center space-x-3 mb-2">
                <div className="w-10 h-10 bg-[#7c3aed] rounded-xl flex items-center justify-center text-white font-bold text-xl shadow-sm">
                    J
                </div>
                <div>
                    <h1 className="font-extrabold text-[22px] tracking-tight text-[#7c3aed] leading-none">JOYSTICK</h1>
                    <p className="text-[11px] text-gray-500 font-medium mt-1 uppercase tracking-wider">The Joy of Play</p>
                </div>
            </div>

            {/* Navigation */}
            <nav className="flex-1 px-4 space-y-1">
                <div className="flex items-center space-x-3 bg-[#7c3aed] text-white px-4 py-3 rounded-xl cursor-pointer shadow-sm">
                    <Compass size={20} />
                    <span className="font-semibold text-sm">Browse</span>
                </div>
                <div className="flex items-center space-x-3 text-gray-600 hover:bg-gray-200 px-4 py-3 rounded-xl cursor-pointer transition-colors">
                    <Library size={20} />
                    <span className="font-semibold text-sm">Library</span>
                </div>
                <div className="flex items-center space-x-3 text-gray-600 hover:bg-gray-200 px-4 py-3 rounded-xl cursor-pointer transition-colors">
                    <Users size={20} />
                    <span className="font-semibold text-sm">Social</span>
                </div>
            </nav>

            {/* Bottom Section */}
            <div className="p-4 space-y-4 mb-2">
                <div className="flex items-center space-x-3 text-gray-600 hover:bg-gray-200 px-4 py-3 rounded-xl cursor-pointer transition-colors">
                    <Settings size={20} />
                    <span className="font-semibold text-sm">Settings</span>
                </div>
                
                <div className="border-t border-gray-200 pt-4 px-2">
                    <div className="flex items-center space-x-3 cursor-pointer">
                        <img src="https://i.pravatar.cc/150?img=11" alt="User" className="w-10 h-10 rounded-full border-2 border-white shadow-sm" />
                        <span className="font-semibold text-sm text-gray-800">User Profile</span>
                    </div>
                </div>

                <button className="w-full bg-[#7c3aed] hover:bg-[#6d28d9] text-white flex items-center justify-center space-x-2 py-3 rounded-xl font-semibold shadow-md transition-colors mt-2">
                    <Upload size={18} />
                    <span>Upload Game</span>
                </button>
            </div>
        </div>
    );
};

export default Sidebar;
