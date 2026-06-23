import React from 'react';
import Sidebar from '../components/layout/Sidebar';
import Header from '../components/layout/Header';
import Pill from '../components/ui/Pill';
import FeaturedGame from '../components/ui/FeaturedGame';
import GameCard from '../components/ui/GameCard';
import { Link } from 'react-router-dom';

// Import images
import neonDrifterImg from '../../assets/images/neon_drifter_1782210863875.png';
import harvestValleyImg from '../../assets/images/harvest_valley_1782210875323.png';
import arcaneTacticsImg from '../../assets/images/arcane_tactics_1782210885729.png';
import canyonDriftImg from '../../assets/images/canyon_drift_1782210899692.png';

const Home = () => {
    return (
        <div className="flex h-screen bg-white text-gray-900 font-sans overflow-hidden">
            <Sidebar />
            
            <div className="flex-1 flex flex-col overflow-hidden">
                <Header />
                
                <main className="flex-1 overflow-y-auto bg-white">
                    <div className="max-w-[1400px] mx-auto px-8 py-8">
                        
                        {/* Filters Row */}
                        <div className="flex items-center space-x-3 mb-8">
                            <span className="text-[13px] font-bold text-gray-400 tracking-widest mr-2 uppercase">FEATURES:</span>
                            <Pill active>All Games</Pill>
                            <Pill>Multiplayer</Pill>
                            <Pill>Controller Support</Pill>
                            <Pill>Mac OS</Pill>
                            <Pill>Free to Play</Pill>
                        </div>

                        {/* Featured Hero */}
                        <div className="mb-12">
                            <Link to="/play/skyward_odyssey">
                                <FeaturedGame />
                            </Link>
                        </div>

                        {/* Trending Section */}
                        <div className="mb-8 flex items-center justify-between">
                            <div className="flex items-center space-x-2">
                                <div className="text-[#7c3aed]">
                                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                        <path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
                                    </svg>
                                </div>
                                <h2 className="text-2xl font-extrabold text-gray-900">Trending Now</h2>
                            </div>
                            <button className="text-[#7c3aed] text-sm font-semibold hover:underline">View All</button>
                        </div>

                        {/* Game Grid */}
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 pb-12">
                            <Link to="/play/neon_drifter"><GameCard 
                                image={neonDrifterImg}
                                title="Neon Drifter"
                                developer="PixelPunk Studios"
                                tag="Action"
                                price="$9.99"
                            /></Link>
                            <Link to="/play/harvest_valley"><GameCard 
                                image={harvestValleyImg}
                                title="Harvest Valley"
                                developer="Cozy Games Co."
                                tag="Simulation"
                                price="Free"
                            /></Link>
                            <Link to="/play/arcane_tactics"><GameCard 
                                image={arcaneTacticsImg}
                                title="Arcane Tactics"
                                developer="Tabletop Digital"
                                tag="Card Game"
                                price="$12.50"
                            /></Link>
                            <Link to="/play/canyon_drift"><GameCard 
                                image={canyonDriftImg}
                                title="Canyon Drift 64"
                                developer="Retro Revive"
                                tag="Racing"
                                price="$4.99"
                            /></Link>
                        </div>
                    </div>
                </main>
            </div>
        </div>
    );
};

export default Home;
