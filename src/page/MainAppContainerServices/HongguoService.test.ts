import { describe, expect, it, vi } from "vitest";
import { HongguoPlatform } from "../../platforms/HongguoPlatform";
import { HongguoService } from "./HongguoService";

type Page = { platformData: PlatformData[]; totalPage: number };
type SearchResult = Page & { allPlatformData: PlatformData[] };

const row = (title: string) => ({ title }) as PlatformData;
const rows = (...titles: string[]) => titles.map(row);

/** 最小现场：与容器的 `pushAllData` 同语义（票号不符即丢弃）。 */
function makeCtx(initial: Partial<MainAppContainerState> = {}) {
  let state = {
    searchKeyword: "",
    currentPage: 1,
    totalPage: 0,
    updating: false,
    requestToken: 0,
    mediaData: null,
    allMediaData: [],
    currentOnDemandPlay: () => {},
    ...initial,
  } as unknown as MainAppContainerState;
  const ctx = {
    getState: () => state,
    setState: (patch: Partial<MainAppContainerState>) => {
      state = { ...state, ...patch };
    },
    pushAllData: (token: number, data: PlatformData[], total: number) => {
      if (state.requestToken !== token) return;
      state = {
        ...state,
        allMediaData: [...state.allMediaData, ...data],
        totalPage: total,
        updating: false,
      };
    },
  } as unknown as MainAppContainerActionContext;
  const page = async () => (await state.mediaData) as Page | null;
  return { ctx, state: () => state, page };
}

describe("红果搜索服务", () => {
  it("空关键词：清掉结果，不出网", () => {
    const search = vi.spyOn(HongguoPlatform, "searchSeriesBasicsData");
    const { ctx, state } = makeCtx({ searchKeyword: "" });

    HongguoService.search(ctx, 10);

    expect(search).not.toHaveBeenCalled();
    expect(state().mediaData).toBeNull();
    expect(state().totalPage).toBe(0);
  });

  it("首屏：占票号、置 updating，落地后写总页数", async () => {
    const result: SearchResult = {
      platformData: rows("甲", "乙"),
      allPlatformData: rows("甲", "乙"),
      totalPage: 2,
    };
    const search = vi
      .spyOn(HongguoPlatform, "searchSeriesBasicsData")
      .mockResolvedValue(result);
    const { ctx, state, page } = makeCtx({ searchKeyword: "全球死考" });

    HongguoService.search(ctx, 10);

    expect(state().updating).toBe(true);
    expect(state().requestToken).toBe(1);
    expect(state().currentOnDemandPlay).toBe(HongguoPlatform.VOD);
    // 第 1 页的 offset 是 0
    expect(search).toHaveBeenCalledWith("全球死考", 1, 10);

    await page();
    await Promise.resolve();

    expect(state().allMediaData.map((item) => item.title)).toEqual([
      "甲",
      "乙",
    ]);
    expect(state().totalPage).toBe(2);
    expect(state().updating).toBe(false);
  });

  it("命中本地缓存：只切页，不再出网", async () => {
    const search = vi.spyOn(HongguoPlatform, "searchSeriesBasicsData");
    const { ctx, page } = makeCtx({
      searchKeyword: "全球死考",
      currentPage: 2,
      totalPage: 3,
      allMediaData: rows(...Array.from({ length: 15 }, (_, i) => `第${i}集`)),
    });

    HongguoService.search(ctx, 10);

    expect(search).not.toHaveBeenCalled();
    expect((await page())?.platformData.map((item) => item.title)).toEqual([
      "第10集",
      "第11集",
      "第12集",
      "第13集",
      "第14集",
    ]);
  });

  it("翻页按本地每页条数换算 offset，与已是第几页无关", async () => {
    const search = vi
      .spyOn(HongguoPlatform, "searchSeriesBasicsData")
      .mockResolvedValue({
        platformData: rows("丙"),
        allPlatformData: rows("丙"),
        totalPage: 4,
      });
    const { ctx, state } = makeCtx({
      searchKeyword: "全球死考",
      currentPage: 3,
      allMediaData: rows(...Array.from({ length: 25 }, (_, i) => `${i}`)),
    });

    HongguoService.search(ctx, 20);

    expect(search).toHaveBeenCalledWith("全球死考", 3, 20);
    await Promise.resolve();
    expect(state().allMediaData).toHaveLength(26);
    expect(state().totalPage).toBe(4);
  });

  it("取数失败：解除 updating，已加载列表不被清空", async () => {
    vi.spyOn(HongguoPlatform, "searchSeriesBasicsData").mockRejectedValue(
      new Error("红果搜索请求失败（HTTP 504）"),
    );
    const { ctx, state } = makeCtx({
      searchKeyword: "全球死考",
      currentPage: 2,
      allMediaData: rows("甲", "乙"),
    });

    HongguoService.search(ctx, 10);
    await expect(state().mediaData!).rejects.toThrow(/504/);
    await Promise.resolve();

    expect(state().allMediaData.map((item) => item.title)).toEqual([
      "甲",
      "乙",
    ]);
    expect(state().updating).toBe(false);
  });
});
