import "@testing-library/jest-dom";
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import CrunchyrollSpoilerToggle from "./CrunchyrollSpoilerToggle";
import { settingsManager } from "@/api/settings/manager";
import { SETTINGS } from "@/api/settings/definitions";

jest.mock("@/api/settings/manager", () => ({
  settingsManager: { get: jest.fn(), set: jest.fn() },
}));

const mockGet = settingsManager.get as jest.Mock;
const mockSet = settingsManager.set as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  mockSet.mockResolvedValue(undefined);
});

describe("CrunchyrollSpoilerToggle", () => {
  test("reflects the stored setting", async () => {
    mockGet.mockResolvedValue(true);

    render(<CrunchyrollSpoilerToggle />);

    const toggle = await screen.findByRole("checkbox", { name: /hide next episode spoilers/i });
    await waitFor(() => expect(toggle).toBeChecked());
    expect(mockGet).toHaveBeenCalledWith(SETTINGS.sources.crunchyroll.hideNextEpisodeSpoilers);
  });

  test("toggling saves the new value", async () => {
    mockGet.mockResolvedValue(false);

    render(<CrunchyrollSpoilerToggle />);

    const toggle = await screen.findByRole("checkbox", { name: /hide next episode spoilers/i });
    await waitFor(() => expect(toggle).not.toBeChecked());
    fireEvent.click(toggle);

    await waitFor(() => expect(mockSet).toHaveBeenCalledWith(SETTINGS.sources.crunchyroll.hideNextEpisodeSpoilers, true));
    expect(toggle).toBeChecked();
  });
});
