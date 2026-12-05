// HongguoService.ts
import { HongguoPlatform } from "../../platforms/HongguoPlatform";
import { loadPage, showPage, sliceCachedPage } from "./pagedLoader";

export class HongguoService {
  /**
   * 红果短剧搜索（视频模式的一个来源）。
   * 分页口径与本地每页条数一致：红果按 offset/count 取，所以页码直接换算成 offset。
   */
  static search(ctx: MainAppContainerActionContext, itemsPerPage: number) {
    const { searchKeyword, allMediaData, currentPage, updating, totalPage } =
      ctx.getState();

    if (searchKeyword === "") {
      ctx.setState({ mediaData: null, totalPage: 0 });
      return;
    }
    // 首屏还没加载过：不要沿用上一轮搜索的总页数
    if (!allMediaData.length) ctx.setState({ totalPage: 0 });

    const maxLoadedPage = Math.ceil(allMediaData.length / itemsPerPage);
    const vod = HongguoPlatform.VOD;

    if (currentPage <= maxLoadedPage) {
      showPage(
        ctx,
        {
          platformData: sliceCachedPage(
            allMediaData,
            currentPage,
            itemsPerPage,
          ),
          totalPage,
        },
        vod,
      );
      return;
    }
    if (updating) return;
    loadPage(ctx, {
      fetch: () =>
        HongguoPlatform.searchSeriesBasicsData(
          searchKeyword,
          currentPage,
          itemsPerPage,
        ),
      onDemandPlay: vod,
    });
  }
}
