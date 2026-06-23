import React, { useEffect, useState } from 'react';
import Sidebar from '../components/layout/Sidebar';
import Header from '../components/layout/Header';
import { getCatalog, purchase } from '../../api/storeApi';

export default function Store() {
  const [items, setItems] = useState([]);

  useEffect(() => {
    getCatalog().then(setItems).catch(console.error);
  }, []);

  const handlePurchase = async (itemId) => {
    try {
      const res = await purchase(itemId);
      alert(`Purchase ${res.status}! New balance: ${res.newBalance}`);
    } catch (e) {
      console.error(e);
      alert('Purchase failed');
    }
  };

  return (
    <div className="flex h-screen bg-white text-gray-900 font-sans overflow-hidden">
      <Sidebar />
      <div className="flex-1 flex flex-col overflow-hidden">
        <Header />
        <main className="flex-1 overflow-y-auto bg-gray-50 p-8">
          <h1 className="text-3xl font-extrabold mb-8 text-[#7c3aed]">Item Store</h1>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {items.map(item => (
              <div key={item.id} className="bg-white p-6 rounded-3xl shadow-sm border border-gray-100 flex flex-col">
                <div className="w-full h-32 bg-gray-100 rounded-xl mb-4 flex items-center justify-center text-gray-400 font-bold text-lg">
                  [ Item Image ]
                </div>
                <h3 className="font-bold text-lg mb-2">{item.name}</h3>
                <p className="text-[#7c3aed] font-extrabold mb-4">{item.price} Coins</p>
                <button 
                  onClick={() => handlePurchase(item.id)}
                  className="mt-auto w-full py-3 rounded-xl bg-gray-900 hover:bg-gray-800 text-white font-bold transition-colors"
                >
                  Purchase
                </button>
              </div>
            ))}
          </div>
        </main>
      </div>
    </div>
  );
}
