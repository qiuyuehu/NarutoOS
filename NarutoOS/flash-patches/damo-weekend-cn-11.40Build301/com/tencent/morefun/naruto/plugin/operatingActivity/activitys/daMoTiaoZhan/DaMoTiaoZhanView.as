package com.tencent.morefun.naruto.plugin.operatingActivity.activitys.daMoTiaoZhan
{
   import com.tencent.morefun.framework.base.CommandEvent;
   import com.tencent.morefun.naruto.plugin.operatingActivity.activitys.daMoTiaoZhan.pageView.DaMoPage;
   import com.tencent.morefun.naruto.plugin.operatingActivity.activitys.zhouMoFuLi.ZhouMoFuLiView;
   import flash.display.MovieClip;
   import flash.display.Sprite;
   import flash.events.Event;
   import flash.events.MouseEvent;
   import operatingActivity.command.CloseOperatingActivityCommand;
   import plugin.operatingActivity.daMoTiaoZhan.DaMoTiaoZhanUI;

   public class DaMoTiaoZhanView extends Sprite
   {

      private var _ui:MovieClip;

      private var _curPage:DaMoPage;

      public var _host:ZhouMoFuLiView;

      private var _assetLoad:DaMoTiaoZhanAssetsCommand;

      public function DaMoTiaoZhanView(param1:ZhouMoFuLiView)
      {
         super();
         this._host = param1;
         this._assetLoad = new DaMoTiaoZhanAssetsCommand();
         this._assetLoad.addEventListener(CommandEvent.FINISH,this.onAssetsLoadFinish);
         this._assetLoad.call();
      }

      public function setTime(param1:String) : void
      {
         this._ui["tf_EndTime"].htmlText = param1;
      }

      protected function onAssetsLoadFinish(param1:CommandEvent) : void
      {
         var _loc2_:DaMoTiaoZhanUI = new DaMoTiaoZhanUI();
         this._ui = _loc2_;
         _loc2_.btn_Close.addEventListener(MouseEvent.CLICK,this.onCLickClose);
         _loc2_.goBackBtn.addEventListener(MouseEvent.CLICK,this.onClickBack);
         this._ui.addEventListener(Event.ADDED_TO_STAGE,this.onAddToStage);
         addChild(this._ui);
         this._ui["tf_EndTime"].visible = false;
      }

      protected function onAddToStage(param1:Event) : void
      {
         this._ui.removeEventListener(Event.ADDED_TO_STAGE,this.onAddToStage);
         this._curPage = new DaMoPage(this._ui.page2,this);
         this._curPage.show();
      }

      protected function onClickBack(param1:MouseEvent) : void
      {
         if(this._curPage)
         {
            this._curPage.onReturn();
         }
         this._host.ui.visible = true;
         this._host.applyQuery();
         visible = false;
      }

      protected function onCLickClose(param1:MouseEvent) : void
      {
         new CloseOperatingActivityCommand().call();
      }

      public function close() : void
      {
         if(this._curPage)
         {
            this._curPage.destroy();
            this._curPage = null;
         }
         if(this._ui)
         {
            this._ui.btn_Close.removeEventListener(MouseEvent.CLICK,this.onCLickClose);
            this._ui.goBackBtn.removeEventListener(MouseEvent.CLICK,this.onClickBack);
         }
      }
   }
}
