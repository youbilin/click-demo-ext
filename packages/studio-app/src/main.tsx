import { createRoot } from 'react-dom/client';
import { LazyMotion, domAnimation, MotionConfig } from 'motion/react';
import { App } from './App';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <LazyMotion features={domAnimation} strict><MotionConfig reducedMotion="user" transition={{ type: 'spring', stiffness: 380, damping: 32 }}><App/></MotionConfig></LazyMotion>,
);
