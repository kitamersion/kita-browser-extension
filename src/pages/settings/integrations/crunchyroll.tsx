import React from "react";
import { SiCrunchyroll } from "react-icons/si";
import SourceAutoTrackCard from "./components/SourceAutoTrackCard";
import CrunchyrollSpoilerToggle from "./components/CrunchyrollSpoilerToggle";

const Crunchyroll = () => (
  <SourceAutoTrackCard platform="crunchyroll" title="Crunchyroll" icon={<SiCrunchyroll />}>
    <CrunchyrollSpoilerToggle />
  </SourceAutoTrackCard>
);

export default Crunchyroll;
