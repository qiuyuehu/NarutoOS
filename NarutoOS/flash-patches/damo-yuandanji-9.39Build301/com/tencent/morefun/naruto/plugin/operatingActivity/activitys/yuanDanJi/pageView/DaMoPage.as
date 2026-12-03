package com.tencent.morefun.naruto.plugin.operatingActivity.activitys.yuanDanJi.pageView
{
   import bag.data.ItemData;
   import bag.utils.BagUtils;
   import base.NarutoAPI;
   import base.ProtocalUtil;
   import cardPackage.command.ShowChargeBoxCommand;
   import com.tencent.morefun.naruto.plugin.exui.item.ItemIcon;
   import com.tencent.morefun.naruto.plugin.operatingActivity.activitys.yuanDanJi.YuanDanJiView;
   import com.tencent.morefun.naruto.plugin.operatingActivity.activitys.yuanDanJi.pageView.daMo.DaMoGame;
   import com.tencent.morefun.naruto.plugin.ui.base.BitmapText;
   import com.tencent.morefun.naruto.plugin.ui.box.BaseBox;
   import com.tencent.morefun.naruto.util.GameTip;
   import com.tencent.morefun.naruto.util.StrReplacer;
   import com.tencent.morefun.naruto.util.TimeUtils;
   import def.BoxFlagDef;
   import def.ProtocolCmdDef;
   import flash.display.DisplayObject;
   import flash.display.MovieClip;
   import flash.display.Sprite;
   import flash.events.MouseEvent;
   import flash.geom.Point;
   import flash.geom.Rectangle;
   import naruto.component.controls.ButtonNormalBlue;
   import plugin.operatingActivity.yuanDanJi.HelpUI;
   import plugin.operatingActivity.yuanDanJi.Number23;
   import server.SocketProtocol;
   import serverProto.activity.ProtoAwardPackageBox;
   import serverProto.activity.ProtoDharmaHitRsp;
   import serverProto.inc.EmptyMessage;
   import serverProto.inc.ProtoItemInfo;
   import ui.command.ShowTextBoxCommand;

   public class DaMoPage extends BaseTabPage
   {

      private var m_baseView:YuanDanJiView;

      private var view:MovieClip;

      private var _bitmapText:BitmapText;

      private var _iconArr:Vector.<ItemIcon> = new Vector.<ItemIcon>();

      private var game:DaMoGame;

      private var assistButton:Sprite;

      private var _generation:uint = 0;

      private var _queryGeneration:uint = 0;

      private var _startGeneration:uint = 0;

      private var _awardGeneration:uint = 0;

      private var _destroyed:Boolean = false;

      private var _openUIRsp:ProtoDharmaHitRsp;


      public function DaMoPage(param1:MovieClip, param2:YuanDanJiView)
      {
         super();
         this.view = param1;
         this.m_baseView = param2;
         this.hide();
         this.initUI();
      }

      private function initUI() : void
      {
         var _loc2_:ItemIcon = null;
         this.game = new DaMoGame(this.view,this.applyStart,this.applyAward,this.gameOver,this.onAssistStatus);
         this._bitmapText = new BitmapText(new Number23(),23,32,0,false,"1234567890",null,true);
         this._bitmapText.mouseChildren = this._bitmapText.mouseEnabled = false;
         this.view.container_artNum.addChild(this._bitmapText);
         this.view.btn_help.addEventListener(MouseEvent.CLICK,this.onClickHelp);
         this.createAssistButton();
         var _loc1_:int = 0;
         while(_loc1_ < 6)
         {
            _loc2_ = new ItemIcon(45,45);
            this._iconArr.push(_loc2_);
            _loc1_++;
         }
      }

      private function createAssistButton() : void
      {
         var native:ButtonNormalBlue = new ButtonNormalBlue();
         var reference:DisplayObject = this.view["btn_help"] as DisplayObject;
         var anchor:Rectangle = reference.getBounds(this.m_baseView);
         native.label = "完成本轮";
         native.width = 136;
         native.height = 28;
         native.name = "damoCompleteCurrentRound";
         // Keep the New Year side tabs clear of the button tip.
         native.x = anchor.right - native.width - 18;
         native.y = anchor.bottom + 10;
         native.buttonMode = true;
         native.useHandCursor = true;
         native.mouseChildren = false;
         native.addEventListener(MouseEvent.CLICK,this.onAssistClick);
         this.assistButton = native;
         this.m_baseView.addChild(this.assistButton);
         this.updateAssistButton();
      }

      private function updateAssistButton() : void
      {
         if(this.assistButton == null)
         {
            return;
         }
         var enabled:Boolean = this.view != null && this.view.visible && this.m_baseView != null && this.m_baseView.visible &&
            this.game != null && this.game.isStart && !this.game.isGameOver && !this.game.isAssistActive;
         this.assistButton.visible = this.view != null && this.view.visible && this.m_baseView != null && this.m_baseView.visible;
         // Keep the visible hit area active so repeat clicks cannot fall through to the stage hammer.
         this.assistButton.mouseEnabled = this.assistButton.visible;
         this.assistButton.buttonMode = enabled;
         this.assistButton.alpha = enabled ? 1 : 0.45;
      }

      private function onAssistClick(param1:MouseEvent) : void
      {
         param1.stopImmediatePropagation();
         if(this.game != null && this.game.assistCompleteRound())
         {
            this.updateAssistButton();
         }
      }

      private function onAssistStatus(param1:String, param2:int) : void
      {
         this.updateAssistButton();
         if(param1 == "award-timeout")
         {
            GameTip.show("达摩奖励回包超时，请重新进入游戏后再试。");
         }
      }

      public function cancelAssist() : void
      {
         if(this.game != null)
         {
            this.game.cancelAssist();
         }
         this.updateAssistButton();
      }

      private function onClickHelp(param1:MouseEvent) : void
      {
         var _loc2_:HelpUI = new HelpUI();
         var _loc3_:BaseBox = new BaseBox(_loc2_,true,true);
         _loc3_.closeButton = _loc2_.btn_close;
         _loc3_.show();
      }

      private function applyQuery() : void
      {
         this._queryGeneration = this._generation;
         ProtocalUtil.instance.sendMessageAndRsp(ProtocolCmdDef.CMD_ACTIVITY_DHARMA_HIT_QUERY,new EmptyMessage(),ProtoDharmaHitRsp,this.onQueryS2C);
      }

      private function onQueryS2C(param1:ProtoDharmaHitRsp) : void
      {
         if(this._destroyed || !this.view || !this.view.visible || this._queryGeneration != this._generation)
         {
            return;
         }
         if(Boolean(param1) && Boolean(param1.ret) && param1.ret.code == 0)
         {
            this._openUIRsp = param1;
            this.updateView();
         }
      }

      private function applyStart() : void
      {
         if(this._destroyed || !this.view || !this.view.visible)
         {
            return;
         }
         var generation:uint = this._generation;
         if(int(this._bitmapText.text) == 0)
         {
            if(this._openUIRsp == null || this._openUIRsp.remainCostCount == 0)
            {
               GameTip.show(I18n.lang("as_operatingActivity_f08becd4b03c782ae1279190e8a45757001"));
               }
            else
            {
               new ShowTextBoxCommand(StrReplacer.replace(I18n.lang("as_operatingActivity_f08becd4b03c782ae1279190e8a45757"),this._openUIRsp.cost),BoxFlagDef.OK | BoxFlagDef.CANCEL,true,null,function(param1:int):void
               {
                  if(param1 == BoxFlagDef.OK && !_destroyed && generation == _generation && view && view.visible)
                  {
                     startGame();
                  }
               }).call();
            }
         }
         else
         {
            this.startGame();
         }
      }

      private function startGame() : void
      {
         this._startGeneration = this._generation;
         ProtocalUtil.instance.sendMessageAndRsp(ProtocolCmdDef.CMD_ACTIVITY_DHARMA_HIT_START,new EmptyMessage(),ProtoDharmaHitRsp,this.onStartS2C);
      }

      private function onStartS2C(param1:ProtoDharmaHitRsp) : void
      {
         if(this._destroyed || !this.view || !this.view.visible || this._startGeneration != this._generation)
         {
            return;
         }
         if(Boolean(param1) && Boolean(param1.ret) && param1.ret.code == 0)
         {
            this._openUIRsp = param1;
            this.updateView();
            if(this._openUIRsp.firstIn == 0)
            {
               var generation:uint = this._generation;
               this.game.frist(function():void
               {
                  if(!_destroyed && generation == _generation && view && view.visible)
                  {
                     playGame();
                  }
               });
            }
            else
            {
               this.playGame();
            }
         }
      }

      private function playGame() : void
      {
         this.game.start();
         this.setMouseEnable(false);
         this.updateAssistButton();
      }

      private function applyAward() : void
      {
         this._awardGeneration = this._generation;
         // Inspect the native envelope so error replies also release the pending hit.
         ProtocalUtil.instance.sendMessageAndRsp(ProtocolCmdDef.CMD_ACTIVITY_DHARMA_HIT_AWARD,new EmptyMessage(),ProtoDharmaHitRsp,this.onAwardS2C,null,false,2);
      }

      private function onAwardS2C(response:SocketProtocol) : void
      {
         if(this._destroyed || this.game == null)
         {
            return;
         }
         if(!this.view || !this.view.visible || this._awardGeneration != this._generation)
         {
            this.game.onAwardResult(false);
            return;
         }
         if(response != null && response.error != 0)
         {
            this.game.onAwardResult(false);
            if(response.error == -7)
            {
               new ShowChargeBoxCommand().call();
            }
            else
            {
               GameTip.show(response.errorStr);
            }
            return;
         }
         var param1:ProtoDharmaHitRsp = response == null ? null : response.serverMessage as ProtoDharmaHitRsp;
         var _loc2_:Point = null;
         var success:Boolean = Boolean(param1) && Boolean(param1.ret) && param1.ret.code == 0;
         if(success)
         {
            this._openUIRsp = param1;
            this.updateView();
            _loc2_ = new Point(300,170);
            _loc2_ = this.view.localToGlobal(_loc2_);
            NarutoAPI.showAward(param1.award,_loc2_);
         }
         this.game.onAwardResult(success);
      }

      private function gameOver() : void
      {
         this.setMouseEnable(true);
         this.updateAssistButton();
      }

      private function updateView() : void
      {
         var _loc2_:int = 0;
         var _loc3_:ProtoAwardPackageBox = null;
         var _loc4_:ProtoItemInfo = null;
         var _loc5_:ItemData = null;
         var _loc6_:ItemIcon = null;
         var _loc1_:Date = new Date(this._openUIRsp.endTime * 1000);
         this.m_baseView.setTime(TimeUtils.getFullTimeStrUnion(this._openUIRsp.endTime));
         this.setCount(this._openUIRsp.remainCount);
         this.removeAllIcon();
         if(this.game.isStart)
         {
            _loc2_ = 0;
            while(_loc2_ < this._openUIRsp.box.length)
            {
               _loc3_ = this._openUIRsp.box[_loc2_] as ProtoAwardPackageBox;
               if(_loc3_.awardStatus == 2)
               {
                  _loc4_ = _loc3_.award[0];
                  _loc5_ = BagUtils.createItemData(_loc4_.id,_loc4_.num);
                  _loc6_ = this._iconArr[_loc2_];
                  _loc6_.loadIconByData(_loc5_,true,true);
                  _loc6_.x = 7;
                  _loc6_.y = 50 + _loc2_ * 45;
                  this.view.addChild(_loc6_);
               }
               _loc2_++;
            }
         }
      }

      private function setCount(param1:int) : void
      {
         this._bitmapText.text = String(param1);
         this._bitmapText.x = -this._bitmapText.width / 2;
         this._bitmapText.y = -this._bitmapText.height / 2 - 3;
      }

      private function removeAllIcon() : void
      {
         var _loc1_:ItemIcon = null;
         for each(_loc1_ in this._iconArr)
         {
            if(Boolean(_loc1_) && Boolean(_loc1_.parent))
            {
               _loc1_.parent.removeChild(_loc1_);
            }
         }
      }

      private function setMouseEnable(param1:Boolean) : void
      {
         if(Boolean(this.view) && Boolean(this.view.parent))
         {
            this.view.parent.mouseEnabled = this.view.parent.mouseChildren = param1;
         }
         if(this.m_baseView)
         {
            this.m_baseView.isLock = !param1;
         }
      }

      override public function show() : void
      {
         this.view.visible = true;
         this.updateAssistButton();
         this.applyQuery();
      }

      override public function hide() : void
      {
         ++this._generation;
         this.view.visible = false;
         if(this.game)
         {
            this.game.stop();
         }
         this.setMouseEnable(true);
         this.updateAssistButton();
      }

      override public function destroy() : void
      {
         this.view.btn_help.removeEventListener(MouseEvent.CLICK,this.onClickHelp);
         this._destroyed = true;
         ++this._generation;
         this.cancelAssist();
         this.setMouseEnable(true);
         if(this.assistButton != null)
         {
            this.assistButton.removeEventListener(MouseEvent.CLICK,this.onAssistClick);
            if(this.assistButton.parent)
            {
               this.assistButton.parent.removeChild(this.assistButton);
            }
            this.assistButton = null;
         }
         this._bitmapText.destroy();
         var _loc1_:int = 0;
         while(_loc1_ < this._iconArr.length)
         {
            this._iconArr[_loc1_].destroy();
            this._iconArr[_loc1_] = null;
            _loc1_++;
         }
         this._iconArr = null;
         this.game.dispose();
         this.game = null;
         this._openUIRsp = null;
         this.view = null;
         this.m_baseView = null;
      }
   }
}
