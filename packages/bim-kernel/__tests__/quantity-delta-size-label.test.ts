/**
 * @jest-environment node
 *
 * #2656 item 3: a pipe sized in a pack material printed its group's word twice
 * ("+98 ft of 15" reinforced concrete pipe pipe"). A size group that already
 * ends with the group's word is the row's label on its own; a built-in
 * material still reads "4" cast iron pipe".
 */
import { sizedGroupLabel } from "../src";

describe("quantity delta size group labels", () => {
  it("drops the group word when the size group already names it", () => {
    expect(sizedGroupLabel('15" Reinforced concrete pipe', "Pipe")).toBe('15" Reinforced concrete pipe');
    expect(sizedGroupLabel('18" reinforced concrete pipe', "Pipes")).toBe('18" reinforced concrete pipe');
  });

  it("keeps the group word for a built-in material", () => {
    expect(sizedGroupLabel('4" cast iron', "Pipe")).toBe('4" cast iron Pipe');
    expect(sizedGroupLabel('4" PVC', "Pipe")).toBe('4" PVC Pipe');
  });

  it("only matches a whole trailing word", () => {
    expect(sizedGroupLabel('2" standpipe', "Pipe")).toBe('2" standpipe Pipe');
  });
});
