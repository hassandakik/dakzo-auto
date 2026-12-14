import { useState } from 'react';
import DemoApp from './DemoApp';
import WorkshopApp from './WorkshopApp';

export default function App() {
  const [demo, setDemo] = useState(false);
  return demo ? <DemoApp onExit={() => setDemo(false)}/> : <WorkshopApp onDemo={() => setDemo(true)}/>;
}
