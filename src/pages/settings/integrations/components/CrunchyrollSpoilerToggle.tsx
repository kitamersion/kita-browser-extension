import React, { useEffect, useState } from "react";
import { Flex, Switch, Text } from "@chakra-ui/react";
import { settingsManager } from "@/api/settings/manager";
import { SETTINGS } from "@/api/settings/definitions";

const SETTING = SETTINGS.sources.crunchyroll.hideNextEpisodeSpoilers;

// Blurs the "Next Episode" thumbnail on Crunchyroll watch pages and trims its title to the episode
// number. The content script follows this setting live, so open tabs update without a reload.
const CrunchyrollSpoilerToggle = () => {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    let isMounted = true;
    settingsManager.get(SETTING).then((value) => {
      if (isMounted) setEnabled(value);
    });
    return () => {
      isMounted = false;
    };
  }, []);

  const handleToggle = () => {
    const updated = !enabled;
    setEnabled(updated);
    settingsManager.set(SETTING, updated);
  };

  return (
    <Flex justifyContent={"space-between"} alignItems={"center"} gap={4}>
      <Text color="text.secondary" fontSize="sm">
        Hide next episode spoilers (blur thumbnail, show only the episode number)
      </Text>
      <Switch isChecked={enabled} onChange={handleToggle} aria-label="Hide next episode spoilers" />
    </Flex>
  );
};

export default CrunchyrollSpoilerToggle;
